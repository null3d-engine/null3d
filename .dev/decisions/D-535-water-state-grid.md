# D-535: A state grid for ripples, wakes and drifting foam

Status: decided and built. Task: #931, the water part of the second AAA pass for the showcase scenes.

Summary: `createWater` and `createOcean` take a `state` grid, by default a preset-sized history pass
of up to 256 texels, that holds height, vertical velocity, foam thickness and foam age from frame to
frame. Objects push it with up to 256 pushes a frame, and the surface reads its slope for short
ripples and its foam for wakes that drift with the current and fade. It runs as one compute pass on
WebGPU and in compatibility mode and as one fragment pass on WebGL2, follows the sketch's clock at a
fixed timestep, and keeps no pass on a WebGL2 device that fails the float-target probe.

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
- The solver follows the sketch's clock with a fixed timestep. Speed and foam life hold at any frame
  rate, and a held frame runs the time it owes up to ten seconds.
- The preset chooses the grid's size and the runs a live frame may record; the frame-budget governor
  lowers both while frames run long. The technique stays on; only its cost follows the budget.
- State costs nothing when no water asks for a grid: no pass, no texture, no change to the picture,
  and no memory in the surface's figures.
- A WebGL2 device whose float targets fail the engine's probe keeps no grid, no pass and a neutral
  texture, and ignores pushes.
- One frame's state path allocates no bytes.
- A frame takes at most 256 pushes, and the call throws for another rather than dropping it.
- The grid's box is world-anchored, so wakes stay where they were made; its edge fades the state to
  nothing instead of reflecting it.

## Data

The grid is one `rgba16float` state with four numbers a texel: red height in meters, green vertical
velocity in meters a second, blue foam thickness from 0 to 1, and alpha foam age in seconds. One
history pass keeps two states. Each run advances a damped wave equation by `dt` (1/60 s by default,
ripples at 1.2 m/s by default) and advects foam along a 64 by 64 flow map, fading it with a 6 s
half-life. The long side is 64, 128, 192 and 256 texels on WebGPU by preset, and 64, 96, 128 and 192
on WebGL2. The box's aspect gives the other side. A fixed `width`/`height` wins over the rows. The
governor scales the long side down to a quarter under load. A 256 by 256 grid takes 2 MiB on WebGPU
and compatibility mode and 1.5 MiB on WebGL2 (32 and 24 bytes for each texel of one state, from
[the render API](../../docs/api/render.md)); a 64 by 64 grid takes 128 KiB or 96 KiB. The flow map
takes 32 KiB and the push list 4 KiB. No Rust code changed, so the core WebAssembly growth is 0 B.

One live frame records whole fixed steps from elapsed sketch time, up to the preset's cap: 2, 3, 4
and 5 on WebGPU, and 2, 2, 3 and 4 on WebGL2. A 120 Hz page records one run every other frame and a
30 Hz page two, so one second of sketch time gives 60 runs at either rate. A held frame records up
to 600 runs (10 s). Push places reach the pass as shares of the box, so half precision keeps them
within about a twentieth of a texel at the preset sizes.

Parity, from `tests/image/water-state.spec.ts` on Chrome on a Mac at 32 by 32 cells with a constant
1.5 m/s current and a steady push, comparing each GPU path with the thread's solver: the worst
differences stay inside the test's limits of 0.02 m height, 0.08 m/s velocity, 0.05 foam and 0.15 s
age on WebGPU, compatibility mode and WebGL2. The readback follows the runs the GPU recorded.

Look and surface drive, from `tests/image/water-state-surface.spec.ts` at 480 by 270: an empty grid
draws the same picture as water without a grid (0.000 per cent of pixels differ on every path). On
the lake a grid with a steady push differs from the empty grid in 13.01 per cent of pixels on WebGPU,
6.23 per cent in compatibility mode and 13.23 per cent on WebGL2; on the sea the shares are 17.04,
9.21 and 17.37 per cent. A held frame now runs the second of pushes that its hold owes.

The frame path allocates nothing: `tests/image/water-state-frame-alloc.spec.ts` pushes the same
contact and updates the water in a loop on the page's own thread and reports no allocation in the
add-on's code.

Cost, as the pass timed on and off in alternating rounds of one page load at Low at 1920 by 1080 on
the same Mac (`tests/image/water-state-cost.spec.ts`):

| Path | Low, ms | Medium, ms | High, ms | Ultra, ms |
| --- | --- | --- | --- | --- |
| WebGPU | -0.066 | 0.429 | 0.637 | 0.178 |
| WebGL2 | -0.270 | -0.356 | -1.562 | 0.400 |

The load was 2.2 to 3.6 during the WebGL2 runs and 2.7 to 2.9 during the WebGPU runs. The frame's
own GPU time moved by more than a millisecond between rounds, so these differences sit inside the
noise. The earlier 2.282 ms figure measured one 256 by 256 fragment pass at Low on WebGL2. The preset
rows now draw 64 texels at Low and 192 at Ultra on WebGL2, and 64 at Low and 256 at Ultra on WebGPU,
so their areas are 1/16 and 9/16 of that figure.

## Look

The surface reads the grid's height gradient as short ripples in its normal and its foam as foam
broken by the same flecks that break the stone foam, with its age thinning it. In the held picture
the empty grid is byte-identical, and a steady push leaves a visible patch of ripples and foam on
the lake.

On the harbour, 32 of the 33 moored boats lie in the basin box and push the grid with foam 0.85 and
radius 5 m; the one far anchorage at (150, 490) stays outside. The ocean's memory-foam band is 0.2
to 0.5 of thickness times age and flecks. In the held route frame at 29.4 s, High, 640 by 360 on
WebGPU, the harbour with the grid differs from the same frame without it in 2,209 pixels (0.96 per
cent), and 531 pixels brighten in green by more than 24 levels out of 255, as light foam around the
hulls. With the old 0.12 push foam the same comparison brightens 415 pixels; the foam is light, not
a blanket. On the creek, 69 breaking stones in the current inside the foam box push the grid. The
close held view at 0.5 s differs in 15.2 per cent of pixels when the grid is on, 8.4 per cent
brighter, as foam spreads and drifts around the stones. The grown route view at 17 s differs in 0.73
per cent of pixels, 3,355 brighter along the stream. A steeper foam threshold or a larger push
radius would whiten most of the close view, so the stones keep light steady pushes.

## Decision

Take one state grid in `@null3d/water` as a standalone `createWaterState`, accepted as `state` by
`createWater` and `createOcean` and returned as `water.state` or `ocean.state`. The grid owns one
history pass with a compute form and a byte-identical fragment form, a flow map made once from the
bodies' current, and a 64 by 8 push texture (two texels a push, 256 pushes). The request's push list
is filled into a fixed array and uploaded each frame; a steady push is an acceleration in meters a
second squared and an impulse is a velocity jump in meters a second, divided across the frame's
runs. The surface samples the newest state through the texture's layer, as the wind field does. A
grid is a feature of the add-on with `waterStateGrid` and `waterStateSteps` rows, a budget and a
quality callback that rebuilds its pass when the preset or the governor changes the size. The water
and ocean surfaces take a new material when the grid's texture changes.

The alternatives considered were:

- A CPU height field, one sample a frame in the sketch. It gives no GPU normals or foam memory and
  repeats the per-frame cost in the sketch; rejected.
- Separate ripple code in each scene. It fails the add-on boundary and the three-path rule; rejected.
- Another material texture for the grid's box. The water material already held five of its six
  texture slots and its uniform row held 27 of the 27 numbers left by five textures. The state grid
  takes the sixth slot; the water shader packs the wind layer, foam-map mark, shape-bed mark, state
  layer and wind-field mark into one flags number, and packs the wind ripple and rain into one
  number so that the row holds 26 numbers with six textures. A wind field with no grid keeps its
  water lift and wind ripple through the flags bit, as it did before. No raised limit was needed.

## Consequences

- `packages/water/src/state.ts` and its two shaders hold the grid, the CPU reference solver and the
  tests; `createWater` and `createOcean` read it and call its `update` and `destroy`. A grid whose
  texture changes hands the surface a new material at the next update.
- The water material reads `surfaceState` as `texture_2d_array<f32>` and names its layer through the
  packed `flags`; its other uniforms keep their names and values at full precision except that the
  wind ripple and rain share one packed number.
- `docs/api/water.md` gains the state section, the two option rows, the clock, preset and guard
  text, and the memory and texel-read notes; `skills/null3d-develop/references/api-quickref.md` and
  `recipes.md` describe the grid and pushes; the maintainer guides mark ripples, wakes and foam
  memory as built.
- A grid adds one pass to a sketch's 31, and while a surface has no `state` the add-on adds none.
- The core WebAssembly growth is zero. The add-on's shader gate passes: both compiled WGSL forms build
  for WebGPU and WebGL2. Its size gate warns that the single add-on bundle is over the 64 KB code
  budget: 110.5 KB raw, 42.1 KB gzip and 35.9 KB Brotli, against 64, 24 and 18.5 KB. The base before
  this record was 66.1 KB raw, 18.9 KB Brotli of code, already over the raw and Brotli code budgets;
  this work adds 44.4 KB raw and 17.0 KB Brotli. The warning does not fail the gate (D-225: the owner
  ruled that an add-on over a size budget warns).
- The full `build:check-size` ran at `30142b0064` against `origin/main` `de29dda02f`. The core wasm
  is 529.4 of 535 KB Brotli on WebGPU and 520.9 of 528 KB on WebGL2. The largest start is 262.5 of
  273 KB Brotli, for the pipelined WebGPU page. The gate passed; the branch's earlier growth
  trailers explain the core and page files.
- `bun run bench:gpu-check` at the same head printed:
  `GPU-Checked: de29dda02f..30142b0064 not judged: s4 medium 2.97 to 3.18 ms (+7.1%, same, noise 0.6%); s6 medium 6.10 to 7.99 ms (+28.4%, slower, noise 3.1%); s4 high 4.96 to 4.38 ms (+6.9%, same, noise 42.3%); s6 high 10.61 to 11.08 ms (+6.1%, same, noise 1.7%); the benchmark pages changed between the commits`.
  The benchmark pages changed between the two commits, so the check judged nothing. The run
  overlapped another helper's Island picture test, so its timings are not a quiet-machine verdict.

## Owed picture redraws

The state grid changes the foam and ripples in four existing Creek pictures. At `30142b0064`, on
the three real-GPU paths, these 12 runs fail against their stale references:

- `creek-water-close`: WebGPU 8.376 per cent of pixels differ, red +7.57 levels; compatibility
  mode and WebGL2 fail too.
- `demo-creek`: WebGPU 0.868 per cent (blue +1.52), compatibility mode 0.639 per cent (blue
  +1.12), WebGL2 0.809 per cent (blue +1.31).
- `creek-render-scale-opening`: WebGPU 1.287 per cent, compatibility mode 0.892 per cent, WebGL2
  2.660 per cent (blue +2.83).
- `creek-render-scale-route`: WebGPU 0.939 per cent, compatibility mode 0.836 per cent, WebGL2
  1.587 per cent (red +2.05).

These pictures are not redrawn on this branch: it sits before the shared reference commits, and
the combined #931 branch moves the same Creek and Island pictures through the state grid, shore
waves, crown floor, clean shade, hex tiling, fog and surface masks. The four Creek references on
the `chrome-real-gpu`, `chromium-swiftshader` and `linux` sets are redrawn once on the combined
#931 branch after it merges onto #915's main, with a CI drawn-images run for SwiftShader and
Firefox Linux. Until then, the 12 real-GPU runs fail on the older references.
