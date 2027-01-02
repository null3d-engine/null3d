# D-257: The water add-on

Status: decided. Built: the `@null3d/water` add-on, its demo, and the reflection's cadence through
the feature host. Built too: one owner for each point where bodies meet, and the Creek's migration.
Built too: the ocean on every GPU path, the waterfall, and rain on the surface. Owed: a quiet run
of the add-on's cost per preset, whose gate has run under load. Tasks: M3-F5, M3-E6, M3-F9.

Summary: `@null3d/water` draws a river and a lake from one shape and an open sea of wave spectra,
with waves, ripples, caustics, foam, soft shores, a reflection and an underwater view. The surface
reads the copy of the scene's depth, or the bed that the shape describes, so a shore fades against
the bed. The reflection's cadence is a feature setting of the preset and the governor. The current
carries the whole wave set downstream, so every crest moves with the river. A page sets the surface's
height, so a slow stream draws nearly flat and keeps its fine ripples. A waterfall falls from a
river's lip along the path of falling water, with streaks that ride the water from the time alone.
Its spray and mist come from the particles add-on, which the water add-on depends on. The Creek
draws its water and its underwater view through the add-on, and keeps no water code of its own.

## Question

The Creek's water needs a custom material, a reflection pass and a post effect. Which parts belong
to the foundation add-on that owns all water, and how do a river and a lake share one description
and one material?

## Rule

- [D-173](D-173-addon-hooks.md): one place per feature. The water add-on owns all water, and the
  reflection pass and transmission stay in the core as general features.
- Both GPU paths are first-class. The surface and the underwater effect use only public API, and
  both paths compile the same WGSL.
- An add-on reaches the engine only through `@null3d/engine` and `@null3d/engine/stats`.

## Data

M3-F5's text sizes the Creek's water at 298 lines of surface code and 201 lines of underwater
effect. It draws:

- long waves that move the surface's vertices and finer ripples in its normal, carried downstream by
  a current;
- caustics on the bed, faded by the water's depth;
- foam at the shore and around the stones, from a map that the scene makes;
- a mirror of the banks and the sky, drawn every other frame on Low and Medium and every frame on
  High and Ultra;
- the surface seen from below, through a window overhead and a faint mirror past its edge;
- an underwater effect with the current's wobble, caustics on the bed and absorption by distance.

Two copies of the wave and caustic formulas exist because each WGSL string compiles alone, and a
test keeps them equal.

M3-E4 gives a custom material the scene's depth behind each pixel. The water therefore reads the
gap to its bed, not a height map that it is told about. M3-E4a lets that material carry its mirror
and foam maps, which the add-on needs.

## Decision

**The shape.** One description has two kinds. A river takes the points along its middle line, its
half width and its depth. A lake takes the points around its shore, its depth and the distance over
which the bed deepens. Both resolve to a body that answers `depthAt`, `contains` and `currentAt`. A
shape may give its bed and, for a river, its current as functions of any point, and its own mesh
detail, for water that a middle line and a width do not describe. The surface mesh comes from the
same body. It is a strip along a river, and a grid over a lake's bounds with the cells outside its
shore left out. The current is in the mesh's texture coordinates, so a leaf or a boat reads it
without a texture.

**The surface.** One material draws every body of one `createWater` call. It declares
`sceneInputs: ['sceneDepth']` and its textures, among them the mirror and the foam map. The gap
between the sheet and the bed behind each pixel gives the water's depth, the tint, the caustics'
reach and the foam. Measured over a band, the same gap gives the soft shore, which fades the alpha
instead of ending on the mesh's edge. A call told `bed: 'shape'` instead carries each vertex's bed
depth in its color, and the surface reads that. The surface draws both faces, and its back face
shows the window overhead.

**The surface's height.** A page asks for a gentle surface with `waveAmplitude`. It scales the long
waves and the wind's lift. The fine ripples keep the strength that `ripple` gives them. So the
surface can lie nearly flat and still ripple. The view from under the water reads the same
waterline. The Creek's water takes a tenth of the base height. At its default wind of 4 m/s the
lift reaches 0.14 m at a crest, against 0.044 m for the three long waves together. The wind's lift
therefore dominates the height, and the long waves set the crossing crests at 1 m to 3 m. The four
Creek pictures draw the calmer surface, and a Mac's references are redrawn. Those references were
already stale for the valley's new plants, so the redrawn set holds both changes. The software set
is owed to a CI run.

**The reflection cadence.** The pass redraws every other frame on Low and Medium and every frame on
High and Ultra, and a caller may give its own cadence. [The cadence through the feature
host](#the-cadence-through-the-feature-host) says how. The pass costs the same as a reflection pass
of the Creek's own.

**The underwater view.** `createUnderwater` takes the water object. The waterline therefore follows
the same long waves and the same current, and the effect shows only near or under the surface. It keeps the
Creek's per-pixel test, wobble, caustics and absorption.

**A camera on a boat.** The underwater view, the sea's mesh and the reflection's cadence read where the
camera stands in the world. The engine's world getters give this frame's place in `onLateUpdate`, and
the frame before's in `onUpdate`. So a scene with a camera under a parent calls each `update` in
`onLateUpdate`. Any other camera gives its own place, which is right in both.

A late camera shows at the waterline. The near plane is small, so a rise of 1 m/s moves the line by about
18% of the picture's height in a frame at 60 fps, with a `near` of 0.1 and a `fov` of 50.

The effect counts in meters, and the engine's depth under a scaled parent counts in the parent's units.
So the docs ask for parents of scale 1. A division by the scale would cost each carried camera another
matrix read in each frame, for a scene that a group of scale 1 already solves.

The picture test `water-boat-line` draws from a rising, turned boat, and must match the picture of a
free camera at the same place.

**The Creek.** It draws its water through the add-on, and `water.ts` and `underwater.ts` are gone.
Its bisect switches keep working: `without=water` leaves the water out, and `reflect=always` and
`reflection-scale` set the reflection's cadence and its size. The three differences that once kept
the Creek on its own water are closed:

- **The current.** The add-on turns each wave's direction into the current's frame and carries the
  whole set at the current's speed, so the crests keep every angle between them and every one drifts
  downstream. A river may also give its current as a function of any point, so the Creek's straight
  sheets follow the stream's winding middle line. The caustics and the foam flecks drift the same
  way, each in two copies that take turns, so no pattern stretches where the current changes.
- **The thickness.** A shape may give its bed as a function of any point, and the water may read it
  in place of the copy of the scene's depth (`bed: 'shape'`). The mesh carries each vertex's bed
  depth in its vertex colors. The Creek gives the analytic bed that its land uses.
- **The shore.** The Creek's material draws opaque, and its bed ends the surface where the bed meets
  it. The add-on's soft shore remains for a scene that gives no bed.

The owner ruled that all visible motion follows the river, and that the crests stay. A block match
on the close view at three moments moves the near band's median -73, -80 and -99 degrees, against
the -90 of straight downstream, and its spread falls by more than half. The far band has only eight
blocks, so its angle is coarse: that limits the precision of the figure, not the direction, and
every far block points downstream.

The Creek's three sheets keep the columns and rows of the water that it drew itself, so their
surfaces have the same vertices and triangles. The close picture at 640 by 360 guards the carried
set, because its frame fills with the surface. The three bank views are 320 wide and draw the stream
as a ribbon a few dozen pixels across, so no crest pattern reads there. The add-on's unit tests
carry the wave copies in step, check that the whole set travels with the current, and check a shape's
own bed, current and mesh.

### The cadence through the feature host

The water is M3-E6's first user. The cadence is a feature setting, `reflectionEvery`, with the row
2, 2, 1, 1, declared to `defineFeature` and resolved by `FeatureHost` for the preset in use. The
add-on needs no handler of its own on the preset. The setting declares the governor `double`, so
each of the frame-budget governor's steps doubles the wait, up to every 16th frame. The caller's
`reflectionEvery` merges into the row before the host reads it, so the bisect switches name their
own cadence and the governor steps that cadence.

The feature's budget takes the reflection's measured cost from D-120's phone check, 3.4 ms for the
pass on the S25, halved on the presets whose cadence draws every other frame: 1.7 ms on Low and
Medium and 3.4 ms on High and Ultra. These figures come from D-120, not from a run of the add-on.
The budget's `min` is 0.25, so the governor stops at every 16th frame.

The owner accepted that last step as the cap, on these figures. With the cadence forced to every 16th
frame on every preset, the water changed on a beat of about 135 to 140 ms. That page drew at 115 to
120 frames a second, so on a 60 Hz screen the beat is about 0.27 s. The reflections visibly jerked.
The step stays because four doublings separate it from the preset's cadence. It therefore appears
under sustained pressure rather than in passing, and a scene that never reaches it never pays for
it. The alternative was to stop the ladder at 8 and let the render scale take the remaining steps.
The owner was offered it and did not take it: it trades a softer image for steadier reflections.

The stats overlay gives the feature a row named `water`, which shows its cadence and its budget:
`water  gpu not measured  reflectionEvery 2  budget 1.7 of 1.7 ms`. The engine measures no GPU scope
for the feature, because the water records through the reflection pass kind, and the add-on owns no
buffer or texture of its own to report, so `gpuMs` and `bytes` stay empty. The pass's own time stays
in the frame's parts.

The add-on declares one feature per page, as the splats add-on does, so a page makes its water with
one call and gives that call every body. A page that never imports the add-on downloads none of this
code, and the water row goes when the water is destroyed. `packages/water/src/cadence.test.ts` proves
the preset moves the cadence and the overlay figure, the governor's steps double it, a caller's row
is stepped too, and a page with no water has no row.

### Bends tighter than the river

A river's mesh lays its rows square to the middle line. On the inside of a bend tighter than the half
width, the rows crossed, and the surface folded over its own back. The Creek turns by 38 degrees in
the last 2 m before its east lip. There, 203 of its 33,600 triangles faced down on High, and the
view from close by showed them as torn dark lines and flat blue pieces, since a downward face draws
as the water seen from below.

Each row now ends where it meets its neighbor's line, on each side by itself. All points of one row
then lie on one side of the next, so the triangles between them do not turn over. The water past such a cut
lies nearer to another part of the river, whose own rows draw it, so the inside of the bend stays
covered. On the Creek the cut takes at most 0.05 m² of water from the 370 m² sheet. At a sharp corner
of the middle line, the corner's row first turns halfway, or it would lie along the river itself.
A single corner of more than 90 degrees can still fold where the rows lie about half the river's width
apart, or further. The water page asks for more points there, and the mesh has no extra code for it.

A first version turned the rows until none crossed. It moved rows far from the bend, its cost grew
with the square of the length, and a tight meander still folded. The cut is one pass, and a river
without such a bend keeps the mesh that it had, vertex for vertex.

### One height for the drawn surface, the page and the view from below

The surface's vertices took the wind's lift from the grid, which lives only on the GPU. The page's
`surfaceHeight` and the waterline of the view from below left the lift out. In the Creek's dive the
drawn surface stood about 22 mm over the waterline, so a strip of dry bed showed between the two for
about 20 frames. The waterline also left out the `ripple` factor, which cost another 3 mm there.

The lift now takes the wind's steady field, which a page can work out too, through the field's
`steadyAt`. The page gives the view from below the waves' height factor and the lift's height and
phase at the camera. The lift loses the grid's wakes, which are small beside a swell 16 m long. It
gains one rule everywhere, so it no longer steps at the edge of the grid's box. The short crests of
`windRipple` still read the grid.

The surface reads the wind's settings from a half-float texture. A half float holds a time of ten
minutes to half a second, so a sent gust stood up to 45 mm off the page's height. Two rules keep both
sides on the same numbers. The wind rounds its settings to half precision as a page sets them. The
water sends the time of a gust as whole steps and a short rest, which rides in a number that the
swirl leaves free. The wind rounds that time down to a step which both parts hold exactly, so the
drawn gust starts in the frame that sends it. The shader adds one number to another, and no texture
grows.

The page's height is exact at the mesh's vertices alone. On the default mesh of 2 m cells the drawn
triangles lie 15 mm off it at the median and 43 mm at the 95th percentile. A finer default was left
out, as half the spacing makes four times the triangles. A height read off the drawn triangle was
left out too: it takes three times the wave sums, and a river's triangles need a search.

### Where bodies meet

Each body draws its own mesh at the water's level, and the meshes overlap where a river runs into a
lake. In the Water demo, the river's strip runs 2 m past the lake's shore and reaches 1.36 half
widths to each side. The lake's grid reaches past its shore too. Without a rule, the overlap
holds two coplanar surfaces. The water writes depth, so the mesh that drew first took each pixel.
The patch showed hard edges, straight from the river's strip and stepped from the lake's grid. The
river's flowing waves also met the lake's still ones on a line.

A lake's grid reaches two cells past its shore, 4 m at the default cell. A scene's own ground seldom
meets the water on the outline: in the Water demo, the waterline lies 0.6 to 1.2 m past it. A grid
of only the cells with a corner inside the shore stopped short of the waterline in places. The
water then ended there on the grid's stepped edge. Past the band, the scene's ground meets the
water, which fades against it by the soft shore. The cells over dry ground lie under the ground and
draw nothing.

The fix gives each point to one body, through a junction map that `junction.ts` builds with the
meshes. Its texels are 0.25 m, and it covers each overlap with a margin of about 9 m.

- A lake owns the water inside its shore, and a river the water outside every lake. Elsewhere in an
  overlap, the body whose mesh covers the whole texel draws. Where no mesh covers a texel whole,
  each mesh draws its part, which a unit test holds under 1% of the points.
- The other mesh discards the pixel. A pixel left at alpha 0 still writes depth, and the drawing
  body's pixel then fails the depth test: that left holes in the surface.
- The river's waves give way to still water's over 3 m on each side of the meeting. The surface
  mixes the two sets of waves and their caustics. Each wave's phase moves by the current times the
  time. So a current that slows across the band would carry the phases apart more every second.
- Near the meeting, both meshes carry the river's current there, one value for every vertex, so
  their waves match on each pixel. The surface also lies flat within 3.5 m of the overlap and rises
  back over 2 m. The two meshes then lie in one plane, so they agree on the texel of each pixel.
- The vertices take the flatness in their first texture coordinate, beside the body's number, so
  the vertex stage reads no texture. With the map read in the vertex stage too, the largest WebGL2
  shader build was 56.1 KB after Brotli, past the figure that the budget then held. Without it, the
  build is 55.9 KB, against 54.9 KB before the junction.
- `surfaceHeight` and `currentAt` follow the same owner, the same mix and the same flat band.

`packages/water/src/junction.test.ts` lays out the demo's river and lake. It proves that each point
draws once with no hole, and that the lake and the river own their sides. The share runs smoothly
from 1 to 0. The surface lies flat at the meeting, and both meshes carry one current there. A Mac's three `demo-water` pictures are drawn again, and the held frame
shows the mouth only from far away. The other three, the software set, still show the previous tour:
a frame of the loop differs from them in most of its pixels, so a software image run of this branch
is red until a CI run draws them and `images:review` takes them from it.

## The ocean

`createOcean` draws an open sea. Its waves come from two or three bands of wave spectra. Compute
passes transform each band into the height of the sea every frame. The fragment forms of the same
passes draw the chain on WebGL2. It is the compute hook's first user ([D-418](D-418-public-hooks-and-marketplace.md)'s H1, M3-E8).

### Question

How does an open sea turn a wind's spectrum into waves that one material moves and lights, on both
GPU paths, without work on the page's thread?

### Rule

- The compute hook fills the heights in the frame that the material reads them, and the same chain
  has a fragment form for WebGL2. Both forms write the same field: the fragment form keeps the
  row index that its shader names, and the read that compares them keeps that index
  ([D-271](D-271-a-fallback-pass-writes-the-image.md)).
- The add-on owns the ocean as it owns the river (D-173).
- A page's own reads take the heights from the sketch's thread, since a read back from the GPU comes
  frames late. Each band is transformed there at whole steps of 0.2 seconds alone. One complex
  transform gives two real fields: the heights, and how fast they change. A read blends the two steps
  about its time by both, so the height and its speed have no jump, and depend on the time alone.
  - Over a whole tile, the blend misses the exact sum by at most 0.6 mm in the default sea. In a
    storm with waves of 10 m it misses by 0.8 mm. Steps of 0.25 seconds miss by 1.9 mm there.
    Small steep tiles miss by more: a sea of a 20 m tile and a 5 m tile misses by 1.2 mm.
  - `update` works out one band's next step in a frame, and only while a page reads. With a read in
    every frame, one frame in four transforms. That frame takes 0.64 ms, where a transform of all
    three bands at each new time takes 11.6 ms (medians in V8 on a busy M-series Mac).
  - The reads differ from the heights that the GPU draws, on all three paths, since the GPU keeps
    16-bit floats. The gap is at most 3.9 mm for the small waves of the `ocean-waves` test. It is 10
    to 12 mm in the default sea, and 16 to 17 mm in the storm. With a transform at each read, WebGPU
    shows 9.3 mm and 14.3 mm there.
- A pass may not read its own texture. WebGL2 draws a fragment form one texel for each pixel. So a
  stage that each pixel computes alone is the form that both paths share.

### Data

A band of 128 by 128 texels takes seven radix-2 stages for each axis. A sea of three bands runs 14
passes on that grid, then one more that puts the heights in meters and adds the slopes. The plan's
estimate is about 0.5 ms for three bands.

The browser test reads each band's heights back and compares them with the transform on the page's
thread. On WebGPU the worst texel of the read square differs by 0.004 m, and in compatibility mode
by 0.004 m, and on WebGL2 by 0.004 m too, of a field of 0.73 m. The former 0.60 m gap on WebGL2
came from the read: it fetched rows from the other end of the target
([D-271](D-271-a-fallback-pass-writes-the-image.md)). With the read fixed, the three paths draw the
same field, so `ocean-waves` judges WebGL2 like the other tiers.

The reflection keeps its image in the frames that its cadence waits, on every path. The CPU-culled
builder moves a view's turn on before it culls the view, so the turn's pass records its objects.
The sampled texture then keeps the last image between turns. The demo draws on every path, and its
six pictures hold in both reference sets.

The rule the fault broke is worth keeping. A view's turn moves on before anything culls against it.
The cull reads the turn to choose the objects the view draws. The recording reads it again to
choose whether the view draws at all. A frame that reads the turn at two points in time draws an
empty pass on the turn.

**The frame rate, in a quiet window.** At 1920 by 1080 on Low on WebGL2, `ocean-rate` read 60.01
frames a second and a 16.7 ms frame in all three states. The reflection carried its cadence through
the setter, and the one-minute load was 7.7. The test's browser reports a 60 Hz display, so the page
held its display's rate in every state. The page that switched the pass off and on every other
frame read 1.21 frames a second at the same preset.

**The transform's cost, as trials.** Two pairs of trials at Low, with the reflection at its
longest cadence, read the WebGL2 fragment chain as a positive difference in every round: 1.08 to
2.10 ms in one pair and 0.61 to 3.37 ms in the other, a median near 1.5 ms. The WebGPU compute chain
stayed inside the frame's own noise in the same trials: the rounds' differences fell between -0.36
and 0.37 ms, so no figure above zero resolves, and the chain sits under about 0.4 ms. The
transform's grid and bands do not change with the preset, so one figure answers each preset. These
are notes from a busy machine, at a load of 9 to 16, not verdicts. Other sessions built and drew
pictures during the trials, so a round may fall in a picture draw; the two pairs agree on the
direction and the size, which the picture draw cannot give a round, but the figures stay notes.

**The simulation's cost, per path.** `ocean-ablation.spec.ts` draws the cost page with the
simulation on in one page load and off in the next. The camera, the preset and the scale are the
same, and the frame's own GPU time is the difference. The run held the quiet window for ten minutes. The
shared queue held its own jobs back, and the marker in `tools/lib/quiet-window.ts` stopped builds
in other checkouts. The one-minute load was 6.9 before the first batch and 2.0 to 2.4 for the rest. A neighbour's
package build started just before the marker went up and ran about forty seconds into it. The least
of the three batches is the figure that stands, so the batch that shared the machine is excluded by
construction. The least difference of three batches was 2.850 ms on WebGL2, whose batches read
2.850, 3.063 and 3.009 ms.
On WebGPU the batches differ by -0.484, -1.415 and +0.062 ms, and in compatibility mode by -0.319,
+1.462 and -0.540 ms. The chain sits inside the frame's own variation on those paths, so the method
states no cost there. The smallest resolved bound is about 1.4 ms.

**The budget at each preset.** The plan's estimate is 0.5 ms for three bands at 128 squared. The
preset does not change the bands or the grid. Its bands, the mesh's segments and reach, and the
reflection's cadence are `createOcean`'s options. The transform's grid is the module's fixed 128.
The add-on's only preset row is `reflectionEvery`, which paces the reflection. So the figure above
is the figure at every preset. A Mac's 2.850 ms on WebGL2 is 5.7 times the estimate. That is a
finding about the estimate, and the cause is the fragment form. A Mac's ocean sits well inside a
16.7 ms frame at 60 frames a second. The only per-preset reflection figure is the Galaxy S25's,
1.7 ms at Low and Medium and 3.4 ms at High and Ultra ([D-120](D-120-planar-reflections.md)). No
reflection figure exists for a Mac, so the two are not one frame. The phone's reflection beside
a Mac's ocean is a ceiling across two devices. The phone has no ocean figure. This clause does
not ask for one, and a later row that names the class's stand-in device will need it. A Mac's
WebGPU and compatibility chain adds at most about 1.4 ms, so its ocean stays inside the frame there
too.

**The cause of the WebGL2 figure.** The fragment form runs the fifteen 128-squared passes through
the fragment pipeline, fifteen raster passes of 16,384 pixels each. The compute path runs the same
work in one compute pass.

`ocean-cost.spec.ts` keeps the earlier instrument, gated by `NULL3D_OCEAN_COST`: it sends the
reflection to its longest cadence and takes more rounds and longer sides from the environment. The
pass timer names all fifteen transform passes `compute`, so their times do not separate by name.
The design figure for three bands at 128 squared is 0.5 ms
([D-179](D-179-technique-rulings.md) ruling 19).

The first rate runs measured the page while the reflection switched itself off every other frame.
At 1920 by 1080 on Low the ocean drew 1.21 frames a second, and a 64 squared grid gave 1.45.
[D-287](D-287-a-pass-carries-its-cadence.md) then showed that the switch recompiled the render graph
every frame: with the pass carrying its cadence, the same page and the same draws held 60 frames a
second in all three states. So the figures below measure the recompile, not the transform, and a
quarter of the pixels taking away 18 per cent of the cost fits a fixed per-frame cost.

The switched page read these, with the first column as its on-and-off difference.
**Every figure below measures the recompile, not the transform.**

| Option | Difference | Frame | Rate |
| --- | --- | --- | --- |
| Three bands at 128 squared, as it stands | 675 ms | 833 ms | 1.2 fps |
| Two bands | 450 ms | 608 ms | 1.6 fps |
| One band | 225 ms | 383 ms | 2.6 fps |
| A 64 squared grid | 169 ms | 327 ms | 3.1 fps |
| A 32 squared grid | 42 ms | 200 ms | 5.0 fps |
| A 16 squared grid | 11 ms | 169 ms | 5.9 fps |
| No simulation, the analytic waves | 0 | 158 ms | 6.3 fps |

The rows assume that the difference follows the pixels, which the 64 squared run already
contradicted. Neither that run nor these figures measures the transform, so the bands and the grid
are unmeasured as levers. The cost per preset is owed before either is chosen.

### Decision

**A band.** A band is a square tile of the sea whose waves are a sum of plane waves. The Phillips
spectrum gives each wave an amplitude from its length and the wind, and a seeded random number in
the page gives its phase. The page generates about two hundred thousand numbers once, at startup,
and uploads them as a texture of a layer for each band. The spectrum is normalized so that the raw
sum of its waves has a spread of one. The transform then adds the spectrum with no scaling of its
own. Every intermediate value stays inside the range that a 16-bit float keeps.

**The chain.** Each stage is a compute pass on a 128 by 128 grid, with a band to a layer. A pass
carries its stage and the three tiles in its values, so one compiled shader runs every stage, and it
reads the pass before it as a texture of the maps' group. The first horizontal stage adds the waves
at the sketch time, in the bit-reversed order that the butterfly takes. No pass then turns the input
over. The first vertical stage turns its own axis the same way. A fifteenth pass scales each band to
its significant height and writes the slopes along x and z from the heights beside it, with the
tile's other edge standing in for the one past it.

**The surface.** One material reads the three bands of the last pass at each band's own scale. It
sums their heights for the vertices, sums their slopes for the normal, mirrors the sky with the
slopes, breaks foam on the crests, and fades where the bed behind it rises to meet the surface. The
bands' tiles differ, so the material samples each layer at its own share of the world.

**Breaking crests.** The crest foam is the smoothstep of the wave height, shaped by breakup noise.
Two value-noise octaves run at zero degrees to the world's axes: their flat fade plateaus make
thresholded flecks look like square blocks from above, as the owner saw on the Ocean demo. The crest
flecks now turn each octave a different way and bend the fine one with the coarse one, as the stone
foam's clumps do. The foam amount is `smoothstep(0.44, 1.0, crest * (0.3 + 0.85 * crest_flecks(p, t)))`, so it
gathers into a sheet where the crest is high and thins to flecks at its edges. The state grid's foam
and the shore's breakers keep the unrotated flecks, so their pictures do not move. The crest flecks
run only where the crest mask is above zero, and the grid and shore flecks only where those terms
exist. At 1920 by 1080 High on an M3 Max, the guarded shader's median frame time was 24.4 to
24.6 ms against 24.2 to 24.6 ms before, inside the run-to-run spread. `demo-ocean`'s three
chrome-real-gpu references are redrawn; about 4.7 to 5.0 per cent of their pixels change, and the
docs shot `docs/images/api/water/ocean.webp` is drawn again from the new reference. The
chromium-swiftshader references of `demo-ocean` are owed to CI's next drawn run.

**The mesh.** A square grid follows the camera, and its cells grow with distance, so the eye sees
fine waves without a mesh of millions of vertices. The camera's place is the mesh's origin, and a
vertex's world place is the origin with its place in the mesh.

### Consequences

- The ocean takes 15 of the 31 passes that a sketch may add, beside its reflection. A sketch that
  draws a sea leaves room for its own passes.
- The read buffers of the GPU-driven path took ids that a view of the tenth pass also took, so a
  frame of many passes mapped a view's frame buffer as a read's buffer. The per-view ids now start
  after the read buffers, and a unit test in each builder refuses their meeting.
- The add-on's own page draws the sea on the three GPU paths, and a browser test reads each band's
  heights back and compares them with the transform on the page's thread.
- The WebGL2 page's first rates measured the frame's recompile, not the transform
  ([D-287](D-287-a-pass-carries-its-cadence.md)). With the pass carrying its cadence, the same page
  holds 60 frames a second, so the transform's cost per path and preset is owed rather than known.
  The data's table keeps the switched page's figures as the reading that the cadence replaces.
- The three GPU paths draw one sea. `ocean-waves` reads each band's heights back and compares them
  with the page's transform: the worst texel differs by 0.004 m of a 0.73 m field on WebGPU, in
  compatibility mode and on WebGL2, after [D-271](D-271-a-fallback-pass-writes-the-image.md) made
  the read keep the rows that the shader names. The demo draws on every path: its WebGL2 tier runs
  at Medium, whose cadence is two, and the reflection keeps its last image there.

### The color of deep water

Water only filtered the bed under it, so an open sea needed a floor and a shore stopped at its edge. `createOcean` takes a `body`: a linear color that the water scatters back, and the depth that hides about two thirds of the bed. The share of the bed's light falls as `exp(-(depth / distance)^1.5)`, so the shallows stay clear longer than in an even haze.

One surface color cannot do this. The engine tints the light that passes through by the base color, and lights the scattered share with the same color. A mix of the bed's white tint and the water's dark blue gave a gray band at half depth. Red rose again there, although deeper water must always lose red.

| Option | Verdict |
| --- | --- |
| A: mix the two colors, and correct the share that passes by their brightness | Rejected: one brightness serves three channels, so the gray band stayed |
| B: add the water's color as emitted light | Rejected: it ignores the scene's lights, so the sea glows at night |
| C: a color of its own for the light that passes, `Surface.transmissionColor` | Chosen: each color keeps its share at every depth |

`transmissionColor` follows the rule of [D-304](D-304-sky-normal-and-occlusion-once.md): only WGSL that names it gets the code. It serves other surfaces too, such as stained glass under pale dust.

- Each color of the water's own light comes in as fast as the bed's light of that color goes out. One rate for all three left less red at half depth than in the deep, because the attenuation takes red first.
- The default tone curve cuts a red below zero, which draws a line along one depth. The even rates and a body with a little red avoid it. A body of `[0.012, 0.06, 0.105]` still shows the line, and `[0.03, 0.06, 0.105]` does not in daylight. Weaker light needs more red, up to 0.044 for this color. So does a longer distance: at 15 m the same color loses its red over a stretch of depth, and at 8 m it does not. A softer limit in the tone curve would change every scene.
- The bed shows through the material's `color`, whose default is dark. A sea with a body wants a white one.
- From below, what lies behind the surface is air, so the water's color stays out, the surface has no thickness, and its normal faces the eye. The thickness gives the material its attenuation, which would otherwise take away the light of the far sky.
- Foam mixes with the light that the water scatters, and the base color takes that sum divided once by the share that does not pass. A division before the mix leaves a bright blue or pink rim where thin foam lies over shallow water.
- A level view gains no depth, so a wave as high as the eye turned clear in a pale line two pixels high. The view keeps a least fall of a tenth for a surface less than a quarter of a meter under the eye, or above it. The limit fades out by three quarters of a meter, so a shore seen from a person's height keeps its exact depth.
- The color and the distance hold for the life of the sea. No setter changes them.
- The water takes its depth from the ray's fall, which is exact in the middle of the view and a little short toward the edges.
- `tests/image/ocean-body.spec.ts` checks every depth from 1 to 40 m over an even slope, on the three GPU paths. It also limits how hard each color bends on the screen from sand to deep blue. Over 0.2 and 0.5 m of water, it holds every pixel of a foaming sea between the clear water and thick foam.

### No mirror for water out of view

A garden pool costs a second draw of the scene, also when no pool shows. On Island's tour the pools
lie outside the view for 22 of 27 seconds. So `createWater` tests the box of each body against the
view of its `camera` in every frame, and gives the mirror no frame while every box lies outside.

- The room round the view grows with the camera's last turn and move, and the frame that brings the
  water back draws the mirror at once. No picture shows an old mirror.
- A camera with no perspective, with a shifted lens or under a parent keeps the mirror drawing. In
  `onUpdate` the place of a camera under a parent is the frame before's, and the test needs this
  frame's.
- The sea has no such test. Its box was in view in each of 492 frames of the tour. A test for a sea
  hidden behind houses would need an answer from the GPU, and that comes some frames late.

### The bend of the view levels off

The surface bends the view of the bed. The engine reads a copy of the solid scene where the bent
line of sight ends, and that copy holds only what the camera sees. The bend took the whole depth.
Over a deep bed the line then landed on a stone from far around. The engine puts back the straight
view at such a pixel, so the stone's outline showed a second time, and a round stone looked torn.

The bend `b` now levels off with the depth `d`: `b = 0.3 * (1 - exp(-d / 0.3))`, in meters. The light
still takes the color of the whole depth. In a river `d` is the smaller of the bed's depth and the
gap to what stands before the bed. So the bend ends at every waterline, with no read of its own.

| Option for a river | Verdict |
| --- | --- |
| Stop the ray where it meets the scene | Rejected: the edges of stones repeat behind them |
| Choose the straight or the bent view pixel by pixel | Rejected: round boulders tear |
| Fade from one to the other by the gap where the ray lands | Rejected: no visible gain over the limit |
| A smooth limit on the bend | Chosen: it holds no hard choice |

#### A round stone in a bed from the scene

With `bed: 'shape'` the bed's depth changes slowly from pixel to pixel. With the default
`bed: 'scene'` it jumps at a stone's outline. Beside a round stone the bed then asked for a long
bend, which landed on the stone, and the stone's own top asked for a short one. So the stone showed
twice. The straight view that the engine puts back does not help, since nothing there lies before
the water.

The surface now checks that the bend fits the depth of the place where it lands. Where it does not
fit, four steps look for the bend that does. The light takes the color of the water over that same
place.

Where the depth jumps, no bend fits, and the view ends two pixels before the stone's rim. The
picture is read smoothly, so a view that ended at the rim mixed in some of the stone. That drew a
dotted fringe there.

| Water | More reads of the depth for a pixel |
| --- | --- |
| `bed: 'shape'`, as in the Creek and Island demos | 0 |
| `bed: 'scene'`, over even ground | 1 |
| `bed: 'scene'`, beside a stone | 5 |

- The search ran for 5% to 22% of the water's pixels in the Water demo, and for 11% to 16% in the
  Terrain demo. That is 1.3 and 1.6 more reads for each pixel of water on average.
- Where the bed looks turned from the sun, the light on it takes 4 more, as the sun's side of a stone
  tells below.
- No timing on a phone exists yet. A quiet run must time both demos before and after.
- `tests/image/water-stones.spec.ts` draws round balls under the water, seen from high and from low
  over it. Each band of their color must show once, and no column of a ball may break into parts.

#### The color belongs to what the view shows

With `bed: 'shape'` the color followed the described bed alone. A boulder close under the surface of a
deep pool then took the color of the pool's full depth, and looked as deep as the bed. The color now
follows the nearer of the described bed and what the scene shows there. Water that hangs over an edge
keeps its color, since the scene lies farther there than the described bed.

With `bed: 'scene'` two measures belonged to the wrong pixel. The depth at the place that the view
shows used the slope of the view at the pixel itself, so plain water from low over it came out up to
14 of 255 too light. That depth now follows from the camera's height and the two distances at the
place. With `colorAlongView` the way through the water was the pixel's own, so a round stone kept a
second, darker cap. The way is now the depth shown over the view's slope. Neither cure takes a read.

#### What stays

- The bend moved the view up to 70 pixels in the test scene, and now moves it 16.
- `tests/image/water-stones.spec.ts` draws two striped boxes in a river. Each stripe must show once,
  in order, between its straight and its bent place.

### The ground beside a thing that stands out of the water

The bent view can land on a rock or a hull that stands out of the water. The engine then shows the
ground straight behind the pixel, with no bend, as the rock cannot lie behind the water. So the bed jumped
along a line in the shape of the rock's outline, one bend above it. At a harbor's quay it cut a sunken
rock in two.

River, lake and sea now look for that outline within twice the bend. Inside that reach the view goes half
the way to it. The ground spreads out evenly up to the rock, to twice its size at most, and no row repeats.

| Way | Result |
| --- | --- |
| No bend where the view lands on the rock | The bed jumps along a line |
| The view ends just before the outline | The line goes, but the last row of ground repeats as streaks |
| Half the way to the outline, from twice the bend | Chosen: no line and no streaks |

It takes two more reads of the depth for each pixel, and six more close to such a thing. Far water, whose
bend is under a pixel, takes none of them.
`tests/image/water-beside.spec.ts` draws a rock before a bed with an even ramp of color.

Where the shape describes the bed, the light took the depth of the thing right behind the pixel. In front
of a rock the bent view passes the rock and lands on the bed, so a pale band ran along its near side. The
light now takes the depth of the place that shows, for one more read over such a thing. The band covered
1,422 pixels of the test's picture on WebGPU, and 198 stay as a thin rim.

The search ends early in some pixels and not in their neighbors. It needs the change of the water's own
depth value on screen, which the shader took between neighboring pixels before the search. On WebGPU a full
row under a pier or a rope then lost the light of the bed. Another read of that change after the search
cured the row, with the same sum. So the graphics compiler most likely moves the change into the search.

The change now comes from the camera alone, as each water has one level. It takes no read and no neighbor.
`tests/image/water-beside.spec.ts` draws white things with straight edges, which cannot darken the water.

### The sea behind and under a boat

The sea bends the view of its bed by the same rule as the river. A drawn hull over 4 m of water
changed this share of the water behind it, against the same view without the hull:

| The most that the bend reaches | Water behind the hull that changes |
| --- | --- |
| The whole depth | 29.2% to 29.6% |
| 0.8 m | 3.5% to 4.0% |
| 0.5 m | 0.85% to 1.26% |
| 0.3 m, chosen | At most 0.02% |

The sea's color then has to belong to the ground that the bent view shows. Three cases differ from
the ground behind the pixel itself:

- **Beside a hull**, the view lands on the bed, meters under the hull. So the sea reads the depth at
  the place where the view lands.
- **On the outline of a thing that stands out of the water**, the copy of the depth may hold the
  thing alone. The sea takes the farthest of the depths at that pixel and the four beside it.
- **On the last pixel of a hull under the water**, the ground beyond the pixel falls away by more than
  2 m. The sea takes the far ground's depth there, for its color and for its fade at the shore.

The last case came from a pale line along a boat in a harbor. The picture's color blends the whole
pixel, and its depth comes from one sample. WebGPU keeps the sample near a pixel's top, and WebGL2
the one near its bottom. So on WebGPU the line's pixels held the hull's depth, 0.2 m to 0.4 m behind
the surface, and the color of sand 14 m behind it.

Two parts of the sea trusted that depth. The color drew almost no water before the sand, and the
`softness` of 2.5 m drew the sea itself almost clear. With only the first part corrected, 76 pale
pixels stayed at that boat. With both corrected, none stayed on WebGPU, WebGL2 or compatibility
mode.

A thing no wider than two pixels keeps its own depth, such as a rope or a sand bar. The sea would
swallow it otherwise.

The bent view can also land on such a thing while the pixel's own ray runs past it into deep water.
That is common from low over the sea, where the thing covers few rows. The sea then colored the thing
by the deep water, and a swimmer's view lost a rope 0.3 m down. So over deep water the sea takes one
look at the place where the view lands. Ground closer to the surface than 2 m there gives the color
its depth, as over shallow water.

| Water | Reads of the depth for a pixel whose bend shows |
| --- | --- |
| Deeper than 2 m, with deep water where the view lands | 4 |
| Deeper than 2 m, with a thing close under the surface there | 9 to 17 |
| 1 m to 2 m | 9 |
| Shallower than 1 m | 8 |
| Even ground close under the surface, as on a beach | 8 |
| The outline of a thing | 9 to 26 |

- In a harbor 18% of the sea's pixels lay over less than 2 m, and on a beach 78% to 100%.
- `tests/image/ocean-hull.spec.ts` draws a box, a round hull, a rope and a sand bar, the
  last two from a boat's height and from a swimmer's. Only the round
  hull shows the pale line, since its waterline runs askew over the picture's rows. The test draws it
  with a narrow and a wide `softness`.

## The water's place among the blended objects

The engine draws blended objects from far to near by the middles of their bounding spheres. Water is
one wide object, and it paints over all that drew before it, since only the opaque scene shows
through it. So a blended object over the water vanished wherever its middle lay further off than the
water's middle.

The Creek's falls showed it. A fall starts as a thin sheet that lies 2 cm over the river, and its
middle lies meters below the lip. From the river the fall drew first, and the river hid that sheet.
Only where a stone stood between the two did the sheet show, as a pale ring round the stone.

- **The water draws first**, at the order -0.5. Its depth then hides what lies behind it, so nothing
  under the surface shows over it.
- **Several waters** share that order, so they still draw from far to near.
- **A page's own order** keeps its relation to the water as long as it is a whole number other than 0.
- **From under the water** nothing changes above the surface: the surface hides blended objects there,
  as before. Those between the camera and the surface always show now.
- `tests/image/water-over.spec.ts` lays panes over and under a lake and the open sea.

## Caustics seen low across the water

The caustics' ridges are about 7 mm wide at their sharpest, a power of 14 over the ridge noise. A
low view along a creek covers more than that with one pixel a few meters off. The ridges then
alias into fine, even lines across the view, like scan lines. A probe drew a shallow creek under an
overcast sky, seen from 1.1 m up. It measured the rows' alternation as the mean second difference
down the rows, beside the same figure across the columns. With the caustics, it read 10.95 levels far off and 3.44
mid-way. With them off, it read 0.66 and 0.51, beside 0.45 to 0.58 across the columns.

So the surface broadens the ridges as a pixel grows. The power falls from 14 to 2 as a pixel grows
from 7 mm to 5 cm. The surface scales the ridges by the power plus one, over 15. A sampling of the
pattern showed that this keeps their mean brightness within 4 per cent from a power of 4 up. At a
power of 2 it is 12 per cent darker.
Where a pixel covers 6 to 15 cm, the caustics give way to that mean. With the change, the probe read
0.64 far off and 0.98 mid-way, and the near ridges still drew sharp. The view from under the water
keeps the sharp ridges. Both copies of the caustics take the power as an argument, so the test
that holds them equal still holds.

### The sun's side of a stone

The surface draws the caustics, and it took their pattern at the place straight over it. Down an
upright wall that place stays the same, so the pattern drew upright stripes. A wall also took more
light than the bed: 15.6 levels of 255 against 8.4 in the test scene.

The pattern now belongs to the place on the surface where the sun's bent ray came in on its way to
the seen point. The light also falls with the angle between that ray and the ground, which comes from
the change of the ground's place between pixels. The wall now takes 0.3 levels, and the bed the same
as before. `tests/image/water-caustics-wall.spec.ts` holds the wall under two fifths of the bed.

- The change between two pixels also reads as a steep side where one thing ends in front of another,
  which drew a thin dark line round tiles and stones. So where the bed looks turned from the sun, the
  shader reads the depth at the four neighbors, and takes the shorter step each way. To leave the light
  whole there was tried first, and it drew a light line round a ball instead.
- Elsewhere it reads no more textures.
- With `bed: 'shape'` the surface does not know what stands on the bed, so only the place moves.

## Patterns that ride the current

The waves, the caustics and the foam's flecks all slid by the current times the sketch's time. Where
the current changes from point to point, as the Creek's winding current does, that offset changes
too, and it grows with every second. So the longer a scene ran, the more each pattern was squeezed
into slanted strokes and fine, even lines across a low view. In the Creek a minute and more into its
route, the lines down one low view alternated 3.4 levels from row to row against 0.6 from column to
column. With the fine waves stilled they read 0.6 and 0.5, which named the waves; the caustics added
bright dashes on the same rows. The foam stretched into a printed hatch, and its long cells broke
into a grid of dots far off.

Each pattern now uses two copies. Each copy rides the current for one cycle of 2 s, then starts
afresh somewhere new. The two take turns half a cycle apart, and each is weighted to nothing at the
moment it starts again. So each pattern moves with the water and never stretches. The CPU's wave
height and the view from under the water use the same two copies, so the waterline still agrees
with the surface. A test holds two points 1 cm apart, whose currents differ by 1 mm/s, within the
waves' own slope after an hour. The old way fails it after ten minutes. With the change, the same
low view reads 0.76 against 0.53. The foam's clumps are round, six to a meter, with a finer octave.
Each octave's grid turns a different way, and the coarse one bends the fine one, so no clump lines
up with the world's axes. Each octave gives way to its mean where a pixel covers one of its clumps.
The foam map still places the foam. Foam is broken water full of air, so it is nearly white and
lets little of the bed through. The coarse clumps are smeared a third of a meter downstream, so
foam lies in streaks behind what breaks the water. Clear water is the rule: foam needs both a
stone close by and a strong fleck. From the Creek's opening camera, 24% of the west arm's water
reads pale, as the concept's does.

**White water from close by.** Solid foam drawn from its far pattern alone reads as smooth paint a
few meters from the camera. So a near layer fades in where a pixel covers less than about 5 cm of
water. It holds three things: wide patches that hang behind what breaks the water, bubbles of three
sizes, and a matte relief.

The bubbles are about 18, 60 and 130 to the meter. A cell pattern gives each bubble a wall, and the
walls' width follows how thick the foam lies. In thick foam they close up. In thin foam they draw out
to a lace of threads, and at the edge the threads part into short pieces. The holes show clear water.

In thick foam the walls reach past the middle of the largest bubbles. Walls that stop short of it leave a net
of dark holes, seen from two meters above. Lumps and noise shift where the walls close, so the rim of a patch
opens unevenly. The noise fades where a pixel covers its grains, or it would flicker. Walls that close sooner
turn the patches into smooth white sheets. `tests/image/water-foam-holes.spec.ts` counts the small holes.

An older layer cut round holes in a white sheet and filled them with a milky tint. It read as paint,
and its relief ran on under the clear water, which drew cracks between the clumps. The relief now
ends with the foam, and the milky tint is a fifth as strong. The new layer reads the foam map no
more often than the old one.

The wide patches used to drift into the lee of a stone at random, one or two at a time, so the amount
of white water there swung like a pulse. Both copies of the patches now draw one pattern, held near
its place as an eddy holds foam, while the bubbles stream through it.

| White water in the lee of a stone in the Creek | Before | After |
| --- | --- | --- |
| Moments within a quarter of the mean | 3 of 9 | 29 of 32 |
| Least and greatest share of the lee | 28% and 62% | 20% and 42% |

The moments lie half a second apart, over 4 s before and 16 s after. The rest of the swing comes from
the froth that tears the patches' edges.
This table was measured before the near foam took the far foam's share, below, which raises its white.

The near and the far foam must cover the same share of the water, or white water thins out as the
camera moves in. A strip with ten strengths of white water, seen from above, gave the share of each
layer at each strength. The near layer's threshold follows from the two curves. It is high where the
map marks little white water and low where it marks much. It also falls as a pixel covers more water,
since the foam's softer edges take from its share there.

| Share of white over all strengths | 3 m | 5 m | 8 m | 14 m | 40 m |
| --- | --- | --- | --- | --- | --- |
| The near layer with the far layer's share | 62% | 60% | 61% | 64% | 63% |

| Share of white at one strength | 0.2 | 0.3 | 0.4 | 0.5 | 0.6 |
| --- | --- | --- | --- | --- | --- |
| Mean of 3, 5, 8 and 14 m | 9% | 26% | 45% | 70% | 88% |
| 40 m | 7% | 24% | 46% | 69% | 86% |

One threshold for every strength showed less than half of the far share close by.
`tests/image/water-foam-amount.spec.ts` holds the four near shares within 20% of each other and of
the far one, on the three GPU paths. Too much weak foam can hide too little strong foam in that sum. So
the test also compares weak, middling and strong foam by themselves, each as a mean of the four heights.
Weak foam stays a little above its far share, or a stone in a slow stream loses its wake.

Where the foam closes, its walls meet and the sheet would read as flat paint. There each bubble keeps
a small dome with a darker line round it, and the foam is brightest where it lies thickest. The domes
change only the color, so the share stays.

**White water by itself where a current breaks.** A stone without a `solid` share gets half white water
where the current runs, and flecks where the water stands. Pictures of the water demo, the add-on's
page and three test waters decided it, from 3 and 9 m, at shares of 0, 0.5 and 0.7. In a current the
flecks read as blurred white blots, and white water reads as foam. In a lake, white water is wrong:
nothing breaks there. The default is a half at the stone's sides and right behind it. In front of the
stone, and from about a stone's width downstream, it falls to about half of that. An even share closed
the whole wake into one mat, and real white water tears open there. The
map holds this share in a third channel, and the shader scales it by the current's own speed, so a
river's slow edge needs no choice either.

The flecks end wherever this share counts, however thin the white water is there. Faded by the amount
instead, the end of the wake was a gray haze of both. The near foam's normal leans little from the
surface's, at most about 14 degrees. Closed foam also
leaves its bubbles out of the normal. Steep bubbles turned from a low sun, and their folds showed as
dark blue steps in white foam. `tests/image/water-foam-default.spec.ts` checks the river and the lake.

**A slow stream has the same foam, only less of it.** Any current draws white water, and its marks
thin out toward a standstill, where half of them are left. So the cells stay crisp and break up into
islands. Flecks held up to 0.12 m/s first, and gave way to white water up to 0.35 m/s. The blurred
blots then lay beside crisp cells, and a slow stream looked foamier than a fast one. The flecks broken
up by a net of lace read as curls. The same test holds the foam's light at six speeds.

**The foam's border wanders.** The map's own shape showed as a straight side along a row of stones. So
the current pushes the place where the shader reads the map from side to side, by up to 12 cm, on a
slow noise. Still water keeps the map's own shape.

Two reads kept grids out of the near layer. The side of a stone comes from the foam map over 20 cm
each way, since neighboring texels differ by whole steps of 8 bits and draw squares. The relief takes
the noise's exact slope, since the difference between two pixels drew bands. The layer adds no
texture. It runs behind the `solid` switch and the distance, so gray foam maps and far water do none
of its work.

A bubble's wall can be finer than a pixel, which would draw square steps. So each wall's edge is at
least three pixels wide in the pattern. A size of bubble that no pixel can show gives way to the
share of water that its walls cover, and costs nothing.

## Rain on the surface

A storm rains on the water, so the surface takes a `rain` amount from 0 to 1, and `setRain` changes
it. The rings follow the weather example add-on's wet surface (`wet.wgsl`). Each cell takes one drop
at a time, with its place and its moment from the cell's hash. Its ring grows and fades over its
cycle. The cell, the rate and the tilt take that block's defaults: 0.9 m, 0.8 rings a second and
0.32. The water's rings differ in three ways. They drift with the current. Two grids half a cell
apart keep them from lining up. The amount leaves a share of the cells dry in each cycle, so a
light rain differs from a downpour.

The surface does not copy the weather block itself. A published package cannot depend on an example
add-on, and the wet block carries puddles, a mirror and asphalt that water does not have. The rings
run behind a branch on the uniform, so dry water does none of their work. They give way where a
pixel covers more than 5 to 16 cm, so far water does not shimmer.

The `water-rain` picture draws a lake in rain, low across the water, on every tier. Against the
same lake with no rain, the rings move 1.9 to 2.4 per cent of its pixels. Each of those pixels moves
by more than a tenth of full scale, on each of the three paths. Under a cloudy sky the WebGPU path draws the lake's mirror of the
clouds differently from the other two, rain or not: core WebGPU draws the sky's volumetric clouds on
High and Ultra, and the other paths draw the flat layer ([D-297](D-297-volumetric-clouds.md)). So
the picture takes a clear sky.

## The waterfall

### Question

The Creek's creek falls off both ends of its cliff, and other scenes need falls too. How does a fall
join a river's end, move without work on the CPU, and get its spray and mist?

### Decision

**The path.** The water leaves the lip level with the river, at the current's speed there. It falls
while the air slows it toward a steady 15 m/s. The distance fallen is the integral of a hyperbolic
tangent, and the motion away from the lip decays with the same drag time. So the column curves over
the lip and then drops almost straight, as a real fall does. A fall of any height keeps streaks that
the eye can follow. `fall.ts` holds the path and the mesh. Its tests hold the column to the lip's
height and width, to the path, to nearly parallel sides, and to a column that never rises.

**The two sides.** The engine draws the column's back faces first and its front faces after them, so
the near side covers the far side in any view. A material with `forceSinglePass` draws both in one
draw, in the order of the triangles. The two sides then take turns on top, row by row, and the fall
shows a ladder of squares.

An order with the back before the front hides the squares, and saves one draw and about 6,000
triangles a fall. It still falls short of two draws. The table counts the pixels that differ from two
draws by more than the given steps of 255, and the largest difference. So the mesh keeps its plain
rows, and the material leaves that switch off.

| The view | One draw, plain rows | One draw, back before front |
|---|---|---|
| The Creek, front at noon | 156,955 over 2, at most 72 | 747 over 2, at most 21 |
| The Creek, side at noon | 199,234 over 2, at most 75 | 170 over 2, at most 17 |
| The Creek, side in the evening | 213,682 over 2, at most 61 | 341 over 2, at most 40 |
| The Creek, over the lip at noon | 202,878 over 2, at most 64 | 4 over 2, at most 16 |
| The test page, near | About 11,700 over 6 | 1,968 over 6, at most 51: a dotted line on the fold |
| The test page, from behind the water | About 50 over 6 | 8,283 over 6, at most 32: the far side on top |

The Creek's pictures hold 1,440,000 pixels and the test page's 518,400. Two draws give the same
picture with either order.

**The light on the threads.** The grids of the water's noise lined up in rows, which showed squares
too, so each layer's grid now leans by its own amount. In a low sun the light also broke each thread
into dashes, since the slopes of the finest bumps change from pixel to pixel. Those bumps now lose
their light with distance, and the long threads keep it. A steep view down the fall also tore the
sheet close under the lip, where the water is still whole, so the outline now starts to tear lower.

**The column.** One closed tube gives the fall its body. Its section is an oval as wide as the
water. The back of the oval follows the path, so no water lies behind the lip's line. The front
stands out from it by the column's depth. That depth is the tongue's thickness at the lip, and it
grows slowly, over about 3 m of the drop, toward 0.6 of the lip's half width each side. So under
the brink the water hangs thin and close to the rock, as the owner asked of the Creek's falls; a
build that reached twice the drawn-in water's width within the first meters drew a slab about 130
pixels deep from the side, which held the fall off the rock. Seen from the side, as
the concept's camera sees its left fall, the fall is a
solid column, and its depth comes from the water's own thickness and the spray round it. An
earlier build used three sheets at different angles. From the side they fanned out from one point
at the lip into thin ribs, and the backdrop showed between them. The material thins the column
wherever the view grazes it, torn by froth and by lobes that ride with the water. So the outline is
soft from every side, and no sheet edge or cut end shows. An apron runs
up the river's surface before the lip, 40 cm unless the fall gives its own `apron`. The river's own
mesh ends at the lip. The apron and the
first meter of the fall skip the fade near a wall behind them: they lie on the river and its brink
by design, and that fade drew the lip as a ruler line where the water left the surface. Over its first
half meter the water swings out unevenly, up to 0.35 m past the lip's line, front and back
alike, so the column keeps its depth. Below the lip the water draws in to about a quarter of its
width over the first meters, and each side wanders in and out on its own, before the spread widens
it again: little while it still falls as a stream, and at its full rate below about 4 m, so it
opens into a veil there, as the concept's falls do. Seen from the front, the outermost water also thins away over the first meters, and the
column's sides break into separate ropes, front and back alike, so the rock shows through. So a
notch as wide as the lip shows rock at both edges of the falling water. A view along the lip,
which sees the ends of the oval face on, keeps them whole; the material learns the lip's direction
across the water for that. A fall may give the height of a cloud that it drops into
(`fadeBelow`). The Creek's cloud draws before the blended objects and cannot hide a fall, so below
that height the fall vanishes itself over the option's depth (`fadeDepth`), each clump at its own height. The water breaks up
and dissolves into mist over the part of the drop above the cloud, so the burst shows. The
concept's falls are short streams that end in a broad mist; a build whose falls ran 6 m on into the
cloud drew a long column where the concept shows only mist. The mesh's texture coordinates carry
each point's place across the lip and
the time since its water crossed it. The material's noise reads those two. So every streak rides
down at the water's own speed, and stretches as the water speeds up, from the sketch time alone.

**The pattern's fade.** Each layer of streaks gives way to its mean where a pixel covers more than
one of its cells. The size of a pixel on the fall comes from the camera, the distance and the
surface's normal. The first build took it from `fwidth`. On WebGL2 that value jumped along each
triangle edge, so each edge drew the pattern's mean and the mesh showed as a grid of light lines.
WebGPU never showed it. The worked-out size is smooth over the sheet and the same on every path.
`water-paths.spec.ts` compares the fall on WebGL2 with compatibility mode.

**The look.** The concept's falls set it. A smooth glassy tongue rolls over the lip. Then a solid
white column of rough ropes falls. The ropes have bright cores, gray shade between them, and torn,
lobed edges. Over the lower half, the column breaks into clumps, and billows of mist gather round
its foot and hide its end.
The ropes are two sets of bands at different spacings that slow noise bends, so no two gaps are
alike. Each has a round profile, and froth breaks its outline into clumps. The froth's clumps keep
about one size down the whole drop: a set of noise layers that ride with the water, each with more
cells for each second, takes over as the water speeds up. The ropes show as shade, so the column
stays solid. Lower down, holes open in the shade first, shaped by the clumps. Each clump ends at
its own height. White water scatters the light that
reaches it from all round. So the sheet takes the sky's light as a surface facing up does, and the
sun's much as one does. It also gives back a share of the air's light, the light that the scene
gives the spray and the mist with `setLight`: lit only by the scene, the Creek's streams read 140 to
160 against the cloud's mist at 185 to 206, a grey ribbon, where the concept's falls are the
lightest thing in their corners. With the share, 0.85 of the air's light, the west stream reads 206,
as the concept's 204 does. A scene can light each fall apart through its own `setLight`. It fades where the copy of the scene's depth shows a wall close behind
it. The mist is particles: large, faint billows sized by the creek, gathered round the column's foot
about four times as wide as it. Many overlap at any place, so they read as one even mist; fewer,
brighter puffs read as separate balls of cotton against the cloud. The mist and the plume draw
after the column, over its lower part, so the water dissolves into them. A scene whose own cloud
draws the mist at the fall's foot, as the Creek's does, passes `mist: 0`: the fall's puffs take
the scene's spray light, not the cloud's, and drew a gray patch over the cloud's brighter mist.

**The river runs on to the edge.** The fall's first water once covered the river: it wore the fall's
own clear color, and coarse froth lay on it. From above that drew two faults, gray smears and an even
teal that hid the bed. The parts were switched off one at a time in the Creek, and both faults were the
fall's. So the fall now draws nothing over the river but about the last 30 cm, where its clear water
thickens from nothing. The river's own bed, color and foam show up to the edge. Past the edge a film with the
river's sheen gains body as the water bends down. Four kinds of foam threads before the edge were drawn
first: marbled streaks, two nets of lace and straight hairs. Each read as a pattern laid on the water, and
smooth water that slips over the sill looked right.

**One line for both meshes.** The fall used to leave from an uneven line of its own, up to 35 cm past
the lip, while the river ended on a straight one. Between the two lay a film with nothing under it. A
`lipForm` now gives the line to both, as points across the water. Each mesh has a vertex at every
point and at the lip's two ends, so the edges agree between the vertices too. The fall still swings out
to its old uneven line over its first half meter, so it keeps its distance from the rock below.

A lip may point aside from the river's end. The river's points are then placed by how far across the lip
they lie, not across the river. A straight row of vertices lies behind the notches, along the lip, and the last
strip runs from it. Without that row, a steep notch in a slanted lip folded the strip over itself.

- A function would let each mesh sample at places of its own, and the edges would part between them.
- A cut in the river's shader would need the line in a texture or in uniforms, on each pixel.

**The threads under a stone.** A stone on the lip leaves a notch in the fall. The first build drew
each notch as two smooth white bands that met in a point. From 10 m away the Creek's fall then
showed a clean zigzag. Now the two finest layers of threads cut the bands, in their cover as well as
in their shade, so dark gaps show. Each thread ends at its own depth, so the notch has a ragged foot.
The same threads start at the lip, and stand out most over the first meter.

At the lip itself the notch is only the narrow lee of the stone, and it widens as the water falls
clear of the rock. A notch as wide as the stone at the lip showed the edge of the bed as a dry slab.

A few drops fall through the notch, in loose groups that come off its edges. Each column of drops
has its own start and speed, because drops on an even grid read as perforated paper. Their cells
count seconds and not meters, so the drops draw apart and grow longer as they fall faster. Where a
pixel covers most of a drop, the drops give way to a faint veil. On the apron before the lip, the
water keeps its soft froth.

**The spray.** The water add-on depends on `@null3d/particles` at the exact version. As
[D-173](D-173-addon-hooks.md) allows, the grass add-on depends on the wind add-on the same way. A
fall makes four systems. A froth stands over the brink, and small drops fly off the column. The mist
gathers where the fall bursts, and a plume rises at its foot. The function `fallEmitters` places
them along the fall's path and turns them across it. Its tests hold the places, the turn and the
rates. `createWaterfall` imports the particles add-on on first use. So a page that draws only water
loads none of it, and neither does a fall with `spray: 0`.

Two other ways were weighed. The add-on could return the emitters' places and leave the systems to
each scene. Every scene would then repeat the same four systems and their tuning, which is a second
copy of the feature. A scene could pass the particles add-on's function in. That is a second way to
make a fall, and the water add-on would copy the particle options' types. Particles are not lit, so
the scene sets their light with `setLight` in each mood.

**The mesh.** The sheet has no vertex offset, so it is a plain mesh. At the default detail it holds
just under 4,000 triangles, below the count at which the engine plans levels for a mesh made in code.

## Consequences

- The add-on's largest material sets were over D-14's first-use shader figure of 58 KB when this was written, and the figure has since risen to 128 KB. The water's
  is 79.9 KB after Brotli; the landing head without this branch measures 79.5 KB, so the branch
  adds at most 0.6 KB. The ocean's was 74.8 KB as this branch measured it, before the landing's
  shader keying changed the build. The growth past the 55.9 KB recorded here earlier is the builds
  that a material naming its surface alpha compiles for alpha to coverage, the alpha hash and a
  masked shadow and motion, which the water's soft shore names (`681d70cea`). The add-on check
  warns and does not fail, by the owner's ruling that an add-on's size is a warning
  ([D-225](D-225-addon-listing-check.md)). The ocean's figure after the keying change is owed, and
  the check measures it with `--skip-browser` once the WebAssembly core is built.
- A custom effect that draws its own pass keeps no pieces in its module, because they never reach a
  host. The underwater effect's pieces would be 93 KB of the add-on's entry. D-225 gives the rule.
- The Creek's pictures draw the add-on, as the add-on's demo does. The Creek keeps the columns and
  rows of the water that it drew itself, so each sheet has the same vertices and triangles as the
  water it replaced. Its four held pictures pass against the references already in the tree on
  WebGPU, compatibility mode and WebGL2, on a Mac and on SwiftShader, so no Creek reference moved.
- The page and allocation gates ran in the browser against E4a's engine: the water page starts from
  another origin under the strict policy, threaded and single-threaded. That is E4a's first user,
  end to end. The allocation gate's later measurements found a residue at the call boundaries,
  which the last two bullets below treat.
- The add-on's cost gate has run at this head. `bun packages/cli/bin/null3d.js check-addon
  packages/water` passed the page, cost, allocation and size gates. Its cost per preset read 2.03,
  2.85, 2.56 and 2.85 ms of GPU time a frame. Its allocation read zero bytes a frame in the add-on's
  own code at that run. Later measurements of the same path found 58 to 135 bytes a frame, so that
  reading was not steady; the audit's same-condition control at `51b4d1f3f` read 74, 77, 63 and 75
  bytes a frame. The machine stood at a load of about 30 to 44 through the run, so the
  cost figures are notes until a quiet run. The transform's own cost is treated above, with the
  WebGPU quiet window and the older path's closed one.
- The ocean's simulation costs 2.850 ms a frame on WebGL2. That is the least of three batches of an
  on/off ablation in separate page loads, against the plan's 0.5 ms estimate. On WebGPU and in
  compatibility mode the same method resolves no cost. The batches straddle zero inside the frame's
  own variation, and the bound is about 1.4 ms. The preset does not change the bands or the grid, so
  the figure is the figure at every preset. A Mac's ocean sits inside a 16.7 ms frame on its own.
  The only per-preset reflection figure is the S25's, and the two devices are not added.
- The add-on's tests cover the shape, the mesh's coverage and winding, a shape's own current, bed
  and mesh, the carried wave set, the wave copies, the foam map and the size gates. The demo
  `examples/water` draws both bodies and the view from below. The package's own page
  (`packages/water/page`, which the tarball leaves out) gives the listing check's page, cost and
  allocation gates a scene to measure. Its lake drains over an uneven lip into a gorge, so the river's
  end and the waterfall draw their shared edge. Its camera swings before that fall, turned by orbit
  controls. It never comes near the water, so the view from under the water adds no effect there.
  `tests/image/water-frame-alloc.spec.ts` checks that path, with the camera low over a river's mouth.
- **A frame's numbers.** The view from under the water turns the camera's three axes from lists it
  made once, and works the lens out only when the field of view changes; it made the axes afresh in
  every frame before. With the page's camera near the water the allocation gate read 107 to 135
  bytes a frame before that change and 72 to 87 after it. Warmed for 150 s and 9,000 frames in
  place of 20 s, the gate still read 58 to 79, so what is left is not warm-up. It is the numbers
  that the view passes to the water's `surfaceHeight` and `currentAt`, the camera's place, and the
  heights they return: a fraction that crosses a call the browser does not inline becomes an object,
  in optimized code too. The audit's same-condition control at `51b4d1f3f` read 74, 77, 63 and 75
  bytes a frame at Low through Ultra, inside that band. With the browser's inliners off, the same
  gate read 166, 161, 153 and 172 bytes and moved the places to the functions that return
  fractions, so the allocation is the boxes and not the sampling.
- **The list path.** The frame's view passes the place, the time and the wave settings in lists. It
  takes the height and the current in one list through `water.sampleAt(place, out)`. The body and
  junction queries behind it have list forms. `update(air, caustics)` reads the sketch's time from
  its context.
- **A shape's current.** A river's own current has the list form `currentInto`. The Creek gives one,
  so a custom current stays on the list path.
- **Outside every body.** The sample gives zero current. That matches `currentAt`. The height keeps
  the first body's fallback.
- **The numeric calls.** `waveHeight`, `surfaceHeight` and `currentAt` stay for callers that pass
  numbers. They write through the list forms.
- **Calls into the math module.** A call that enters the add-on's WebAssembly module makes an object
  for each fraction that it passes or returns, however long the page has run. With fractions as
  arguments, the frame's view made 73 to 155 bytes a frame after 40,000 frames. So the module holds a
  list of fractions for what a call takes and one for its answer. The calls pass whole numbers only.
- **The first minute.** Until the browser has optimized the frame's view, it makes objects of the
  fractions inside each function too. That is 80 to 310 bytes a frame on Chrome 156. It ends within
  3,600 frames and does not come back. The allocation gate samples after 20 s, so it reads part of
  it.
- **The frame-loop test.** `tests/image/water-frame-alloc.spec.ts` runs the path with the engine
  paused and finds no allocation in the add-on's own code. One case runs it as a hot loop. That case
  alone cannot see the module's calls, since the browser builds them into the loop. So the other cases
  run it one frame at a time, after 3,600 frames. Their camera stands close to and above the water
  where a river and a lake mix, over a river with one speed, above a lake, and beside the water.
- The demo's tour is one loop of shots through the route of `examples/lib/cinematic.ts`, as a
  function of the time. It drifts down the river along the bank and dives under the lake for about
  24 s. It then rises, turns to face back over the scene, and circles the valley back to its first
  shot. A tour that dipped beside the river went into the bank for 26% of its flight. One that ran
  past the lake jumped back to the river's source. `examples/water/route.test.ts` keeps the loop at
  least 0.5 m above the ground and 3 m from every boulder, whose foam map shows its texels as blocks
  from closer. It also keeps the dive in the lake and the turn under 30 degrees a second.
- The demo's channel runs the whole valley. So the river starts near the ground's west edge, and a
  second stream leaves the lake's east shore for the east edge. The channel holds water from end to
  end. The lake meets a stream at both ends, which the junction map handles as two meetings.
- The held frame shows the tour at 1 s, so the six `demo-water` pictures change. A Mac's set is
  drawn again at 3.003, 1.021 and 1.149 per cent of their pixels moved. The software set is owed.
  Those three pictures show the previous tour until a CI run of this range draws them, so a software
  image run is red until then.
- Low views of far water read the mirror on the near side of the horizon alone. The waves bend the
  lookup by more rows than the far water covers, and past the horizon the mirror holds bare sky,
  which drew a pale band along the far shore. Each read, with every tap of the gather, now stops
  before the horizon, on the lake and on the open sea (`hold_below`). The center of the
  gather shrinks as a whole, and the four taps around it fold back on the near side of the line. At a
  low view the taps also close in on the line toward the horizon, by the view's downward share. Real
  waves stretch a reflection toward the camera there and hardly to the sides.
- Four other rules for that gather were measured. The count is of the strong pixels in a far
  boulder's reflection in the water demo. A plain fold of all five reads keeps 282 and draws side
  copies in rougher water. A shrink of all five keeps 993, and draws two slanted copies beside each
  small thing on calm water. A shrunk center with plain folded taps keeps 282. Taps that fade out near
  the horizon keep 1,141, and leave torn copies below the things. The chosen rule keeps 770, since
  its taps still reach up and down past the boulder, and it draws no copies. The ocean reads its
  mirror once, so it needs only the shrink. `tests/image/water-options.spec.ts` counts what lies
  beside the things, and it fails on the fold and on the shrink of all five.
- The foam at the edge follows the waves and the current, and a band narrower than a pixel shows at the
  share that it covers. In a round lake with waves, white dashes stood in 45 to 50 per cent of the
  columns of the far shore at 2560 x 1440, and 20 to 21 per cent remain. At 960 x 540 the dashes are
  nearly gone from 50 m on. At 37 m they fall only from 39 to 30 per cent, and nearer than 27 m the foam
  is as before. Creek's close view changes by a few pixels.
- The mirror of a still lake also reads short of a gentle shore. Past the shore the mirror holds bare sky
  under the bank, and the blur drew it as a pale line of a few rows along the far shore. The point of
  the bed behind each pixel tells how far ahead the ground comes up, so this costs no read. Other
  forms of the rule left marks. A depth taken from the waving surface gave specks along a river's bank and
  dashes round a ball under water. The bed's own points left a seam at the edge of each of its
  triangles, which shows where waves or a current bend the mirror. So the rule holds on still water
  alone. `tests/image/water-edge-foam.spec.ts` checks the far shore under a bright sky.
- No read of the mirror may find a thing that stands nearer than the water that reads it. Water behind
  a ball cannot reflect the ball, but a read toward the camera can pass the ball and find its image in
  the nearer water. It then drew a patch of the ball's color behind it. Reads toward the horizon only
  find water further away, so they are safe. For the others, the shader looks at the scene's own depth
  straight above the read's end, up to the pixel's row (`in_view`). A thing stands above its image and
  hides as much water as its image covers. So places that double their distance from the end meet it
  at any height.
- A read that meets a thing steps to the side, past the nearer outline of the thing. The water there
  mirrors nearly the same direction. The further it steps, the less it counts, and the pixel's other
  reads take its share. The environment's light fills in only where they all miss. With more of that
  light, a river below a near bank turned blue and the boulder's image paled.
- The lake and the open sea share the rule, and it needs no new texture. A read of less than a pixel
  looks nowhere. A longer one takes up to 8 depth reads on open water, and more only behind a thing.
- Other cures drew faults of their own. Reads that reach at most half the way to the horizon cured one
  ball, and left the patch behind lower ones. Reads that fell back to the pixel's own row tore dark
  blocks into the bright sky behind each ball. The mirror's own depth would also find things that hang
  over the water, but a reflection pass gives out its color alone.
- Five faults stay. On rough water, faint dashes of a thing's color lie far behind it. There, a few
  single dark pixels also change behind small things in water that mirrors a bright sky. Behind a wide
  thing, the edge of a mirrored hill moves a little. A near bank can draw a faint line of a thing's
  color to both sides of it. A bridge or a branch over the water can leave some of its color just
  behind it, and in rough water faint streaks up to the far shore.
- The step runs at a right angle to the upright line, so it climbs a little toward the picture's edges.
  A step level with the horizon drew no such line beside a bank. But it brought dark specks back
  between two large balls (6,461 changed pixels, from 3,440), and the far boulder's image paled (516
  strong pixels, from 925).
- While the camera rises, the faults change 392 to 1,216 pixels from frame to frame at 1600 x 900. The
  clean water itself changes 4,820 to 22,606.
- `tests/image/water-options.spec.ts` draws seven balls from 0.2 to 1.5 m and two thin posts, and the
  same water without them. It counts each pixel behind the things that differs. Another
  view looks over a near bank, and compares the water beyond it with the view without the bank.
- The far boulder's reflection in the water demo is a little shorter than before: 925 strong pixels at
  1600 x 900, from 934. A flat mirror gives it about the same length.
- These rules change scenes that use none of the new options, and that is wanted. The taps close in at
  every view but one straight down, so the edges of reflections move a little in rough water seen from
  high up too. From under the water, the bed's light no longer falls on the surface's underside, and it
  slants on steep sides.
- In a view 2.4 m above a lake among dark hills, at 1600 x 900, pale pixels at the shore fell from
  83,165 to 31. The count takes pixels brighter than 110 of 255 in rows 430 to 510. The rest are the
  sun's own glitter. `water-edge` and `water-edge-sea` draw the two cases. A margin around the mirror
  was not chosen: the sky lies past the horizon at any size.
- The underside's mirror searches the picture's own depth, so it has a reach: 22 m along the mirrored
  line and 40 m from the camera. It fades into the water's color before both ends, since a search
  that stops short leaves speckle and torn patches. A second pass from under the surface was not
  chosen, because it draws the scene once more for a view that few scenes hold for long.
- The effect lights only what lies deeper than the surface's own troughs. The caustics used to fall
  on the underside of the surface too. `tests/image/water-options.spec.ts` counts the pixels that the
  bed's light moves there, and it must be none.
