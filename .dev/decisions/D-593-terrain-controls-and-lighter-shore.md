# D-593: Terrain returns to its circle, and its far shore draws lighter

Status: decided and built. The demo's picture references and its docs shot await a redraw.
Task: #977.

Summary: The Terrain demo gives the visitor the camera's keys and returns the camera to its slow
circle after 4 seconds with no camera input, easing back over 1.5 seconds. The far shore draws less
grass, fewer plants and boulders, and slightly coarser ground, so at High on a Mac's GPU the mean
frame falls from 17.67 to 12.87 ms and the slowest from 35.73 to 14.00 ms. The engine grows a
leaf-card source's frustum bound as the culling shader does, so the lake's mirror view and a far
shadow cascade drop no copy.

## Question

How does the Terrain demo's camera go back to its automatic circle after the visitor moves it, and
how much of the far shore can the demo leave out while the foreground keeps its look?

## Rule

- The automatic circle stays the default, and the held picture keeps its camera and its foreground
  look.
- The visitor owns the camera after the first camera gesture. When the visitor stops, the camera
  eases back onto the circle over 1.5 seconds, after 4 seconds with no camera input. A gesture
  during the ease takes the camera back at once.
- The camera has the orbit controls of the other demos, and the keys: W, A, S and D move it, and
  turn it while Shift, Control or Meta is down. R and F raise and lower it.
- The lighter scene leaves out what lies far away: shorter draw ranges for the boulders and plants,
  fewer grass blades, a shorter grass draw distance, and coarser ground blocks. The foreground keeps
  its plants, rocks and terrain detail.
- The culling shader places no copy in a slice that has no room for it.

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
`measure-terrain.ts` stepped `engine.measure(5)` 42 times along the demo's camera circle from
`?at=0&bench`. The before run drew the base commit `8a263a3da9`; the after run drew this change.
The two runs took place on the same Mac at different hours, so machine load may move them a little.

### Frame cost at Low on the software GPU

| Measure | Before | After |
| --- | --- | --- |
| Mean GPU time a frame | 1,793 ms | 883 ms |
| Mean triangles a frame | 1,438,065 | 1,085,190 |
| Mean draw calls a frame | 901.5 | 804.7 |
| Page ready | 68.7 s | 46.4 s |

How the data was produced: the same script with `preset=low` and Chrome's SwiftShader GPU, ten
windows of 5 seconds each. SwiftShader reported a GPU time in 2 before windows and 3 after windows,
so the GPU means rest on few samples; the triangle and draw figures cover all ten windows.

### The dropped copies

On the base commit the demo's culling shader dropped copies of levels in every sampled frame: 24 in
one view and 99 to 148 in the other, through the demo's camera circle. The two views are the lake's
mirror view and a far shadow cascade. Both draw leaf cards below the mesh's fixed floor, so the
shader grows the culling bound of their sources; the CPU count tested the ungrown sphere against
the view's frustum. A source just past that sphere still reached the shader's frustum, and the
shader appended it to a slice the count had not sized for it. After the count grows the bound in
the same way, the demo draws 0 dropped copies at `?bench` (24 sampled frames) and logs no warning.

## Look

The foreground keeps its look: the shore's grass, birches, junipers, shrubs, flowers and boulders
stay as they were within the reach of the camera's circle, and the coarser ground blocks show only
in the far hills. The far shore has less grass and fewer plants, which reads as distance haze over
the hills. The base commit's flicker, small shadow patches that flipped between frames, came from
the dropped copies; it is gone with the fix.

## Decision

Take the owner's three requests into the demo and the engine:

- Camera controls: `interact` gains `resumeAfter`, `resumeTime`, `script` and `keyboard` options,
  with `riseSpeed` for the vertical keys. Terrain sets `keyboard: true`, `resumeAfter: 4` and a
  `script` that poses its circle. Its controls list names the drag, right drag, wheel, W/A/S/D and
  R/F keys. Other demos keep the hand-over for the rest of a visit by default.
- Lighter scene: the grass count drops by a fifth, the grass draw distance by 10 m, the boulder,
  birch and juniper reaches shorten, and the ground block error rises from 10 to 12 times the
  preset's threshold. Fewer and shorter blades of far grass, and coarser far ground, cost the least
  look; the foreground and the techniques the demo teaches stay.
- Flicker: fixed in the engine's count of level-of-detail copies (`copies.rs`), not in the demo.
  The count now mirrors the culling shader's grown bound for views that may keep fewer cards than
  the mesh's floor, with a Rust test for a mirror view.

Rejected: removing the birches, junipers or boulders from the scene. Their draw ranges keep the
foreground look and leave the scene's count and its batches unchanged. Rejected: ending the
automatic tour at the first gesture, as the other demos do. The owner asked Terrain to resume.

## Consequences

- `examples/lib/interact.ts` and its tests carry the resume and keyboard options. The other demos
  that call `interact` are unchanged, because the new options are off by default.
- `examples/lib/interact.test.ts` checks the resume ease, a gesture during the ease, and the
  movement and height keys.
- `examples/demos.ts` lists Terrain's controls. `.dev/examples.md` describes the options and names
  Terrain as the exception to the hand-over rule.
- `crates/null3d-render/src/gpu_driven/copies.rs` grows the frustum bound for a mirror or a far
  shadow map as `cull.wgsl` does. This fixes the flicker that the Terrain demo showed when it
  sampled, and keeps the same copies in every other scene with leaf-card views.
- The `demo-terrain` picture moves in every reference set and tier, and the docs shot
  `docs/images/api/terrain/terrain-demo.webp` moves with it. The coordinator redraws the real-GPU
  references and the shot; CI supplies the SwiftShader references.
