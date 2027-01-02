# D-593: Terrain gets camera keys and draws a lighter far shore

Status: decided and built. The three `chrome-real-gpu` `demo-terrain` pictures are redrawn; the
three `chromium-swiftshader` pictures and the device references remain owed. Task: #977.

Summary: The Terrain demo gives the camera's keys to the visitor: W, A, S and D move the camera
and turn it with Shift, and R and F raise and lower it. The automatic circle runs until the first
gesture, and the camera stays with the visitor after it, as in the other demos. The far shore draws
less grass, fewer plants and boulders, and slightly coarser ground, so at High on a Mac's GPU the
mean frame falls from 17.67 to 12.87 ms and the slowest from 35.73 to 14.00 ms. The engine grows a
leaf-card source's frustum bound as the culling shader does, so the lake's mirror view and a far
shadow cascade drop no copy.

## Question

How do the camera's keys join the Terrain demo's orbit controls without changing its automatic
tour, and how much of the far shore can the demo leave out while the foreground keeps its look?

## Rule

- The automatic circle stays the default, and the held picture keeps its camera and its foreground
  look.
- The visitor owns the camera after the first camera gesture, for the rest of the visit. The
  automatic path does not take it back. This is the owner's ruling, and it matches the other demos.
- The camera has the orbit controls of the other demos, and the keys: W, A, S and D move it, and
  turn it while Shift, Control or Meta is down. R and F raise and lower it. The first movement key
  hands the camera over, as a drag does.
- The lighter scene leaves out what lies far away: shorter draw ranges for the boulders and plants,
  fewer grass blades, a shorter grass draw distance, and coarser ground blocks. The foreground keeps
  its plants, rocks and terrain detail.
- The count leaves room for every copy that the culling shader keeps, so no copy is dropped.

## Data

### Counts in the scene and in the drawing

| Measure | Before | After |
| --- | --- | --- |
| Grass blades, four beds at High | 160,000 (40,000 a bed) | 128,000 (32,000 a bed) |
| Grass draw distance | 80 m | 70 m |
| Boulders, five shapes | 3,871, draw to 200 m | 3,871, draw to 170 m |
| Birches, wood and leaves | 240 × 2, no draw range | 240 × 2, draw to 210 m |
| Junipers, wood and leaves | 873 × 2, draw to 260 m | 873 × 2, draw to 200 m |
| Shrubs | 396, draw to 160 m | 396, draw to 160 m |
| Flowers | 2,662, draw to 45 m | 2,662, draw to 45 m |
| Ground block error, times the preset's threshold | 10 | 12 |

A reach is a draw range: it leaves the instances in the scene and keeps them out of the frame past
that distance. The boulders, birches, junipers, shrubs and flowers keep their counts.

### Frame cost at High on a Mac's GPU

| Measure | Before | After |
| --- | --- | --- |
| Mean GPU time a frame | 17.67 ms | 12.87 ms |
| Slowest GPU time a frame | 35.73 ms | 14.00 ms |
| Mean triangles a frame | 3,622,096 | 2,726,664 |
| Most triangles a frame | 4,062,126 | 3,007,765 |
| Mean draw calls a frame | 4,134.1 | 3,372.7 |
| Mean presented frames a second | 42.3 | 53.1 |
| Slowest presented frames a second | 24.0 | 43.6 |

How the data was produced: Chrome for Testing 156 on the M3 Max, on the development server of the
`hiddentao/small-demos-terrain` worktree, at High, viewport 1102 × 822 at device pixel ratio 1.
`measure-terrain.ts`, a scratch script of the #977 work that is not in the repository, stepped
`engine.measure(5)` 42 times along the demo's camera circle from `?at=0&bench`. The before run drew
the base commit `8a263a3da9`; the after run drew the demo at the tree of `bc701b6b06` (with the
engine fix of `7f8f7d646d`), the tree that the branch tip draws in the same camera path. The two
runs took place on the same Mac at different hours, so machine load may move them a little.

### Frame cost at Low on the software GPU

| Measure | Before | After |
| --- | --- | --- |
| Mean GPU time a frame | 1,793 ms | 883 ms |
| Mean triangles a frame | 1,438,065 | 1,085,190 |
| Mean draw calls a frame | 901.5 | 804.7 |
| Page ready | 68.7 s | 46.4 s |

How the data was produced: the same scratch script with `preset=low` and Chrome's SwiftShader GPU,
ten windows of 5 seconds each. SwiftShader reported a GPU time in 2 before windows and 3 after windows,
so the GPU means rest on few samples; the triangle and draw figures cover all ten windows.

### The dropped copies

On the base commit the demo's culling shader dropped copies of levels in every sampled frame: 24 in
one view and 99 to 148 in the other, through the demo's camera circle. The two views are the lake's
mirror view and a far shadow cascade. Both draw leaf cards below the mesh's fixed floor, so the
shader grows the culling bound of their sources; the CPU count tested the ungrown sphere against
the view's frustum. A source just past that sphere still reached the shader's frustum, and the
shader appended it to a slice the count had not sized for it. After the count grows the bound in
the same way, reading the bucket's share of its cards as the shader's `keep_share` does, the demo
draws 0 dropped copies at `?bench` (24 sampled frames) and logs no warning.

## Look

The foreground keeps its look. The `chrome-real-gpu` references redrawn in `0782723a8a` differ
from the old ones by 0.26 to 0.41 per cent of pixels, along the shore grass line and at two small
spots on the near shore, where the grass beds hold a fifth fewer blades. The birches, junipers,
shrubs, flowers and boulders stay as they were within the reach of the camera's circle, and the
coarser ground blocks show only in the far hills. The far shore has less grass and fewer plants,
which reads as distance haze over the hills. The base commit's flicker, small shadow patches that
flipped between frames, came from the dropped copies; it is gone with the fix. The camera's default
tour and its held picture look the same as before, since the keys and manual control act only after
the visitor moves the camera.

## Decision

Take the owner's three requests into the demo and the engine:

- Camera controls: `interact` gains `keyboard` and `riseSpeed` options. Terrain sets
  `keyboard: true`, and its controls list names the drag, right drag, wheel, W/A/S/D and R/F keys.
  The keys move the camera and its target, and the hand-over ends the scripted circle for the rest
  of the visit.
- Lighter scene: the grass count drops by a fifth, the grass draw distance by 10 m, the boulder,
  birch and juniper reaches shorten, and the ground block error rises from 10 to 12 times the
  preset's threshold. Fewer and shorter blades of far grass, and coarser far ground, cost the least
  look; the foreground and the techniques the demo teaches stay.
- Flicker: fixed in the engine's count of level-of-detail copies (`copies.rs`), not in the demo.
  The count now mirrors the culling shader's grown bound for views that may keep fewer cards than
  the mesh's floor, through one shared helper with the core's CPU culling path. Rust tests cover a
  mirror view and a bucket whose own card-sharing level clamps the keep.

Rejected: returning the camera to the automatic circle after a period with no input. The owner
ruled against it: once the visitor takes the camera, it stays under manual control, as in the other
demos. Rejected: removing the birches, junipers or boulders from the scene. Their draw ranges keep
the foreground look and leave the scene's count and its batches unchanged.

## Consequences

- `examples/lib/interact.ts` and its tests carry the keyboard options. The other demos that call
  `interact` are unchanged, because the new options are off by default. The manual docs shots hold
  for the same reason, the Island's included, since it does not set `keyboard`.
- `examples/lib/interact.test.ts` checks that W pans the camera at its height and hands it over,
  and that R raises and F lowers the camera.
- `examples/demos.ts` lists Terrain's controls. `.dev/examples.md` describes the keyboard options
  and names Terrain as one of the demos that need more than the shared rules.
- `crates/null3d-render/src/gpu_driven/copies.rs` grows the frustum bound for a mirror or a far
  shadow map as `cull.wgsl` does, through `LevelRule::card_bound_grow` in `null3d-core`, which the
  culling path shares. This fixes the flicker that the Terrain demo showed when it sampled, and
  keeps the same copies in every other scene with leaf-card views.
- The `demo-terrain` picture moves in every reference set and tier, and the docs shot
  `docs/images/api/terrain/terrain-demo.webp` moved with it. The three `chrome-real-gpu` references
  were redrawn in `0782723a8a`. The three `chromium-swiftshader` references remain owed to CI's
  next drawn run after this branch joins `small-demos`, and the device references to their next
  run.
