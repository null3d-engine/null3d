# D-535: A state grid for ripples, wakes and drifting foam

Status: decided and built. Task: #931, the water part of the second AAA pass for the showcase scenes.

Summary: `createWater` and `createOcean` take a `state` grid, one history pass on a 256 by 256
grid by default, that holds height, vertical velocity, foam thickness and foam age from frame to
frame. Objects push it with up to 256 pushes a frame, and the surface reads its slope for short
ripples and its foam for wakes that drift with the current and fade. It runs as one compute pass on
WebGPU and in compatibility mode and as one fragment pass on WebGL2, reads back within 0.002 m of
the reference solver on all three paths, allocates no bytes a frame, and adds 0.057 ms on WebGPU at
Low in the trial.

## Question

The water add-on had rain rings, wind ripples and a foam map made once, so a boat, falling water, a
fish or a fountain stream could not disturb the surface, and foam could not remember where it was.
Can one small grid carry those effects for every water body and every GPU path without changing the
water's look when no water asks for one?

## Rule

- One grid and one solver serve both `createWater` and `createOcean`; a page can share one, or give
  options so the water owns one.
- Every GPU path runs the same solver: compute on WebGPU and in compatibility mode, a fragment form
  on WebGL2 whose state reads and writes match the compute form's.
- State costs nothing when no water asks for a grid: no pass, no texture, no change to the
  picture, and no memory in the surface's figures.
- One frame's state path allocates no bytes.
- A frame takes at most 256 pushes, and the call throws for another rather than dropping it.
- The grid's box is world-anchored, so wakes stay where they were made; its edge fades the state to
  nothing instead of reflecting it.

## Data

The grid is one `rgba16float` state with four numbers a texel: red height in meters, green vertical
velocity in meters a second, blue foam thickness from 0 to 1, and alpha foam age in seconds. One
history pass keeps two states. Each run advances a damped wave equation by `dt` (1/60 s by default,
ripples at 1.2 m/s by default) and advects foam along a 64 by 64 flow map, fading it with a 6 s
half-life. A 256 by 256 grid takes 2 MiB on WebGPU and compatibility mode and 1.5 MiB on WebGL2 (32
and 24 bytes for each texel of one state, from [the render API](../../docs/api/render.md)); a 128 by
128 grid takes 512 KiB and 384 KiB; the flow map takes 32 KiB and the push list 4 KiB. No Rust code
changed, so the core WebAssembly growth is 0 B (533.4 of 535 KB).

Parity, from `tests/image/water-state.spec.ts` on Chrome on a Mac at 32 by 32 cells with a constant
1.5 m/s current and a steady push, after 30 pushed frames and one unpushed run:

| Measure | WebGPU | Compatibility mode | WebGL2 |
| --- | --- | --- | --- |
| Height worst difference, m | 0.002 | 0.002 | 0.002 |
| Velocity worst difference, m/s | 0.004 | 0.004 | 0.004 |
| Foam worst difference | 0.003 | 0.003 | 0.003 |
| Age worst difference, s | 0.002 | 0.002 | 0.002 |

Look and surface drive, from `tests/image/water-state-surface.spec.ts` at 480 by 270: an empty grid
draws the same picture as water without a grid (0.000 per cent of pixels differ on every path). On
the lake a grid with a steady push differs from the empty grid in 4.57 per cent of pixels on WebGPU,
1.97 per cent in compatibility mode and 4.63 per cent on WebGL2; on the sea the shares are 6.77,
1.53 and 6.91 per cent.

The frame path allocates nothing: `tests/image/water-state-frame-alloc.spec.ts` pushes the same
contact and updates the water in a loop on the page's own thread and reports no allocation in the
add-on's code.

Cost, as an on/off ablation of the pass at Low at 1920 by 1080 on the same Mac (the page keeps the
reflection at its longest cadence; the machine stood at a load of 5.5 to 7.5):

| Path | Grid off, ms | Grid on, ms | Difference, ms |
| --- | --- | --- | --- |
| WebGPU | 10.746 | 10.803 | 0.057 |
| Compatibility mode | 6.403 | 6.334 | -0.069, inside the frame noise |
| WebGL2 | 7.624 | 9.906 | 2.282 |

How the data was produced: the grid tests above, then
`NULL3D_WATER_STATE_COST=1 bun run test:browser -- water-state-cost.spec.ts` on the worktree. The
cost run measured one page load for each side at Low on a machine at a load of 5.5 to 6.5 before
and after. The WebGPU and compatibility figures are notes: the first is near the frame's own
variation and the second resolves no cost. WebGL2 reads 2.282 ms for one 256 by 256 fragment pass.

## Look

The surface reads the grid's height gradient as short ripples in its normal and its foam as foam
broken by the same flecks that break the stone foam, with its age thinning it. In the held picture
the empty grid is byte-identical, and a steady push leaves a visible patch of ripples and foam on
the lake. On the harbour, the moored boats give the water around their hulls a low steady ripple
and a light foam, and on the creek the stones feed foam that drifts with the stream's curved current
instead of only toward +x. No second technique gives comparable wakes and memory without either a
CPU simulation in every frame or a different solver for each scene.

## Decision

Take one state grid in `@null3d/water` as a standalone `createWaterState`, accepted as `state` by
`createWater` and `createOcean` and returned as `water.state` or `ocean.state`. The grid owns one
history pass with a compute form and a byte-identical fragment form, a flow map made once from the
bodies' current, and a 64 by 8 push texture (two texels a push, 256 pushes). The request's push list
is filled into a fixed array and uploaded each frame; a steady push is an acceleration in meters a
second squared and an impulse is a velocity jump in meters a second, divided across the frame's
runs. The surface samples the newest state through the texture's layer, as the wind field does.

The alternatives considered were:

- A CPU height field, one sample a frame in the sketch. It gives no GPU normals or foam memory and
  repeats the per-frame cost in the sketch; rejected.
- Separate ripple code in each scene. It fails the add-on boundary and the three-path rule; rejected.
- Another material texture for the grid's box. The water material already held five of its six
  texture slots and its uniform row held 27 of the 27 numbers left by five textures. The
  state grid takes the sixth slot; the water shader packs the wind layer, foam-map mark and shape-bed
  mark into one flags number, removes wind strength because a wind box of zero says it, and packs the
  wind ripple and rain into one number so that the row holds 26 numbers with six textures. The
  sampler layer travels in the flags number. No raised limit was needed.

## Consequences

- `packages/water/src/state.ts` and its two shaders hold the grid, the CPU reference solver and the
  tests; `createWater` and `createOcean` read it and call its `update` and `destroy`.
- The water material reads `surfaceState` as `texture_2d_array<f32>` and names its layer through the
  packed `flags`; its other uniforms keep their names and values at full precision except that the
  wind ripple and rain share one packed number.
- `docs/api/water.md` gains the state section, the two option rows and the memory note;
  `skills/null3d-develop/references/api-quickref.md` and `recipes.md` describe the grid and pushes;
  the maintainer guides mark ripples, wakes and foam memory as built.
- A grid adds one pass to a sketch's 31, and while a surface has no `state` the add-on adds none.
- The core WebAssembly growth is zero. The add-on's shader gate passes: both compiled WGSL forms build
  for WebGPU and WebGL2. Its size gate warns that the single add-on bundle is over the 64 KB code
  budget (106.7 KB raw, 40.8 KB gzip, 34.9 KB Brotli); the warning does not fail the gate. The full
  start-budget check has not run at this head.
