# D-538: Shore waves and the wash on the sand

Status: decided and built. Task: #931, the water part of the second AAA pass for the showcase scenes.

Summary: `createOcean` takes a `shore`: a box and a depth function. The sea bakes a map of depth
and travel time once at setup, slows its swell in the shallows, stands it up and breaks it into
foam, and draws a wash that runs up the sand and leaves a dark, wet film that dries over `dryTime`.
It draws on WebGPU, in compatibility mode and on WebGL2 with no new pass, reads no state in a frame
and allocates nothing, and the core WebAssembly grows 0 B.

## Question

Can the sea break on a shore and leave a wash that dries, on every GPU path, without a new pass or
a state grid, and with no change to a sea that has no shore?

## Rule

- A sea without a shore bakes no map, builds no mesh, adds no `shore` feature and runs no shore
  code in its vertex or fragment shader; its picture stays as before.
- Every GPU path draws the same shore: the map is baked on the CPU and the surf, wash and ocean
  share one WGSL source. The picture tests pass on WebGPU, in compatibility mode and on WebGL2
  within the same thresholds.
- The sea and the surf overlap across the cross-fade band. Neither writes depth while a shore
  exists, the sea draws first and the surf draws over it, and their alphas together cover each
  pixel once, so the band shows no depth fight and no bed leaks through its midpoint.
- The `shore` feature follows the preset and the frame-budget governor. Its `shoreMesh` setting
  aims at 3.2, 2.4, 1.6 and 1.2 m cells from Low to Ultra, the governor doubles it up to 9.6 m
  while frames run long, and the lowest quality tier leaves the shore out until it ends.
  `ocean.setShoreDrawn(false)` leaves it out at run time for speed.
- The wash follows the shore wave's clock. Half a period apart the breakers and the wash differ.
  At one moment a longer dry time keeps a wider wet band that is darker than the dry sand.
- The shore adds no pass and no per-frame allocation. The wet line's memory is the wave's clock at
  its eight most recent peaks, worked out in eight steps in the wash shader; an older peak can
  matter only when the dry time is beyond about 28 periods.
- The core WebAssembly grows 0 B, and the start download stays within its budget.

## Data

The map is one `rgba16float` texture of `width` by `height` texels, 8 bytes a texel. The texture
format takes four numbers a texel, so the map holds depth in meters (positive under the water,
negative on land) in red, the swell's travel time in seconds from the waterline in green, and zeros
in blue and alpha. Its bake fills the grid from the caller's depth function and solves the travel
time by fast sweeping over the grid, slower where the water is shallow. The Island bay's box is
now 640 m on a side at 384 texels (1.67 m a texel): centered on the bay, it leaves 114 m between the
waterline and every edge, past the 38.4 m border fade (6% of each side). The active shore band
reaches about 66 m out into the water and 35 m up the sand, so all of it keeps full strength. The
box takes 1,179,648 bytes (1.125 MiB). Its bake took 0.89 s at setup in the fix measurement,
including the sketch's `groundHeight` function; a 384 by 384 grid with a cheap depth took 0.19 s.

The surf band's mesh over the Island bay holds 12,980 vertices and 23,694 triangles, and the
wash's mesh 9,652 vertices and 17,404 triangles, at High's 1.6 m aim (one map texel, 1.67 m, a
cell). At Low's 3.2 m aim the stride is two texels: surf 3,741 vertices and 6,382 triangles, wash
2,759 vertices and 4,646 triangles. Medium, High and Ultra all take stride one on this map. No pass
is added, and no texture is written in a frame after the bake.

The picture tests, `tests/image/water-shore.spec.ts` at 480 by 270 on a held frame:

| Measure | WebGPU | Compatibility mode | WebGL2 |
| --- | --- | --- | --- |
| Pixels differing, sea with a shore against one without | 41.35% | 41.28% | 41.23% |
| Pixels differing, half a period later | 38.69% | 38.61% | 38.64% |
| Pixels differing, 60 s dry time against 0.3 s at one moment | 13.33% | 13.17% | 13.32% |
| How much darker the long dry time's pixels are, of 255 | 93.5 | 93.1 | 93.7 |
| Warm sand-colored pixels in the band's lower half, top-down camera | 0.29% | 0.28% | 0.29% |

The top-down probe at 1280 by 720 over the cross-fade band measured 38.4% warm sand-colored
pixels at the reviewed head, 21.3% with only the depth writes removed and the complementary
alphas still in place, and 0.29% with both fixed. The 480 by 270 band test measured 48.3%, 43.4%
and 48.8% on WebGPU, compatibility mode and WebGL2 with both faults restored, 21.4%, 21.3% and
22.0% with only the coverage gap restored, and 0.29%, 0.28% and 0.29% fixed; it fails above 4%.

The Island showcase's held pictures moved from their references by these shares of their pixels:
`demo-island` by 2.311% on WebGPU, 1.839% in compatibility mode and 1.097% on WebGL2; and
`script-demo-island-turned`, `-walked` and `-closer` on WebGL2 by 0.469%, 0.602% and 1.073%. The
changes sit on the bay, where the breakers, the foam and the wet film draw instead of the painted
band and the sketch's own breakers. On the merged state grid head, `demo-island` passes on all three
paths and `script-demo-island-closer` moved another 0.585%, so its real-GPU reference was redrawn
on the merged head.

On the review fixes, `demo-island` moved again by 0.535% on WebGPU (red 2.07 levels of 255 per
pixel), 0.319% in compatibility mode (red 1.37) and 0.488% on WebGL2 (red 2.00); and
`script-demo-island-turned`, `-walked` and `-closer` on WebGL2 by 0.200%, 0.255% and 0.368% (red
1.71, 1.92 and 1.27). The difference maps sit on the bay's cross-fade band, breakers, foam and wet
sand. The three real-GPU `demo-island` references and the three real-GPU script references were
redrawn and accepted.

The shore's cost, measured by `tests/image/water-shore-cost.spec.ts` as an on/off ablation at Low
preset and 1920 by 1080 on the synthetic 120 m beach with a 192 by 96 map (0.625 m texels): at the
fix, Low's 3.2 m aim takes a stride of five texels, so the mesh cells are 3.125 m against the
0.625 m cells the inverted stride built before (High's 1.6 m aim takes stride three, 1.875 m
cells). The frame took 3.778 ms with the plain sea and 5.118 ms with the shore on WebGPU
(+1.340 ms, load 7.4 before and 7.2 after), 3.824 against 5.152 ms in compatibility mode
(+1.327 ms, load 7.7 and 6.7), and 3.354 against 6.313 ms on WebGL2 (+2.960 ms, load 6.7 and
8.7). The earlier figures of +1.034, +1.236 and +1.624 ms were measured on the denser 0.625 m
mesh. The added cost is the surf and wash meshes over the shallow band and the shore terms in
the sea shader: one map lookup, the phase and break functions and the foam. The shore adds no pass,
no render target and no frame allocation; the map is 196,608 bytes at 192 by 96 and 1,179,648
bytes for the Island bay's 384 by 384 box. The `shore` feature's budget is 1.5, 1.5, 2.0 and
2.0 ms a frame from Low to Ultra, with a quarter as its floor.

How the data was produced: `bun run --cwd tests test water-shore.spec.ts --project=chrome-real-gpu
--workers=1 --retries=0` for the picture tests, the image suite for the Island pictures, and
`tests/image/water-shore-cost.spec.ts` for the cost. The bake and mesh figures are from the shore's
own unit tests and the Island box.

## Look

The breakers draw as lines of white water that rise and break in the shallows and thin over deep
water. The wash runs up the sand as blue tongues with a bright line at the swash's front, and its
film darkens the sand to a wet band that stays after the water drains and narrows as it dries. The
sea without a shore draws as before. No other technique gives the slowing, the standing up, the
breaking foam and the drying line together from one baked map.

## Decision

Take a `shore` option on `createOcean`, with the map baked once from the caller's `depthAt(x, z)`.
The swell's phase runs on the shore map's travel time, so its fronts follow the depth contours and
slow as the water shallows. The wave's height grows as the depth falls, its crest skews and breaks
at the break depth, and white water lies behind the crest. The surf band is finer than the sea's
own mesh, which follows the camera, so the sea hands it the shallow water and the two cross-fade
over the depth past the break; both read one shader, the surf with its own setting of one uniform.
The sea draws the band first with enough coverage that the surf drawn over it brings the pair to
one pixel's cover, and neither writes depth while they overlap. The map stores only depth and
travel time: the former shore normal had no reader and left the map. The shore's meshes follow the
`shoreMesh` preset row and the governor, and leave the frame at runtime when `setShoreDrawn(false)`
or the lowest tier takes them out.

The wash's wet film is the decaying reach of the recent swashes at their peaks, each less than the
one before by the drying over its age; the shader works out the eight recent peaks from the same
clock, so no state grid or pass is needed. The island's own breakers, shore foam and painted wet
band leave the sketch.

The alternatives considered were:

- A state grid for the wet line. It would add a pass and a texture to a value that follows the
  periodic wave phase, which the shader already reads from the time. Rejected.
- Shore waves in each scene, as Island's code was. They fail the add-on boundary and the three-path
  rule, and every scene would write the map trace again. Rejected.
- A height-based bake of a single depth band without travel time. The fronts would not slow or
  curve with the bottom, which is the main effect of a real shore. Rejected.

## Consequences

- `packages/water/src/shore.ts` holds the map bake, the wave and wash shapes, the reference forms
  that the tests compare with the shaders, and the surf and wash mesh builders; `wash.wgsl` draws
  the film and the swash, and `ocean.wgsl` reads the map for the height, the foam and the cross-fade.
- `createOcean` takes `shore`, returns `ocean.shore` with the baked map and shape, and its
  `heightAt` includes the shore wave. `bakeShoreMap`, `surfMesh`, `washMesh`, `shoreEdge` and the
  shape functions are exported from `@null3d/water`. `surfMesh` and `washMesh` take an optional
  cell aim in meters, 1.6 by default. `ocean.setShoreDrawn(on)` draws the shore or leaves it out.
- The ocean's material takes one more texture, the shore map, and its uniform row is repacked to
  stay within the 32 numbers that four textures leave. A sea without a shore sets the shore's size
  to zero, skips the shore code in its shaders and adds no `shore` feature.
- The sea registers a `shore` feature beside its `ocean` feature: its `shoreMesh` setting, budget
  and governor steps report in the stats overlay and rebuild the surf and wash meshes when the
  stride changes. The budget is 1.5, 1.5, 2.0 and 2.0 ms a frame from Low to Ultra. The lowest
  quality tier leaves the shore out until it ends.
- `examples/showcase/island/sea.ts` passes the bay's shore and drops its breakers, shore foam and
  painted wet sand. The Island real-GPU pictures are redrawn for it; the software and Linux
  references are owed from the CI `drawn-images` run.
- `docs/api/water.md` gains the shore section and its options; the skill references `api-quickref`
  and `recipes` describe the option; the maintainer guides mark shore waves and the wash as built.
- The shore's own tests are `packages/water/src/shore.test.ts` and
  `tests/image/water-shore.spec.ts`, which fails without the shore and without the drying film.
- Merged `hiddentao/aaa-state-grid` at `30142b0064` (the state grid's clock, presets, guard and push
  fixes) as `1e19dd0c09`. The shore and surf materials rebuild with the state texture when the
  grid's size changes. The shore wave, swash and drying film read the sketch clock and keep no
  stepped state of their own.
- Owed, not local faults: the software (chromium-swiftshader) references for `demo-island` and
  `script-demo-island-*`, and the Linux device references for the same pictures, are stale on this
  base from an earlier shared look change and the review fixes, so a CI `drawn-images` run is owed
  once the #931 branch is prepared for merge. The merged state grid also pushes Creek's breaking
  stones and Island harbour boat foam, so the Creek and Island showcase pictures are to be redrawn
  on the merged head later.
