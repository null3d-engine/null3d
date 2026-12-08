# D-455: Shadow acne near strong local lights: the bias cap and the local shadow view

Status: decided. The local shadow view, the bias changes and W1447 are built. Task: piece 10 of the
baked-light work, Addendum 19 item 4.

Summary: A spot or point light no longer caps its receiver's bias at a texel: it applies the
configured `bias` and `normalBias` in full and moves the receiver at least half a texel toward the
light. A double-sided sphere 0.5 m from a point light showed 21.95% of its lit pixels in half
shadow on WebGPU before, and 0.04% after, on all three paths. A development view, `shadows-local`,
shows the spot and point lights' shadow coverage alone.

## Question

A strong spot or point light close to curved geometry shows rings and speckles of self-shadow on
the surface it lights, even when nothing else casts onto it. Which part of the shadow test causes
it: the per-light bias cap of one tile texel, a missing depth floor for local lights, or the tile's
near plane? And what should the bias do there without moving the sun's shadows?

## Rule

The surface must draw in full light wherever nothing else shadows it, on WebGPU, compatibility mode
and WebGL2, with the default biases. The sun's shadows keep their images, and a user's `bias` and
`normalBias` keep their meaning in meters.

## Data

One radius-1 sphere with a double-sided standard material, one point or spot light with
`castShadows` and nothing else that casts, at preset High on an 800 x 600 canvas, with the
`shadows-local` view, which shows the shadow factor alone. The view reports the share of the
sphere's pixels whose factor is below half, so a pixel that no other geometry shadows is acne.

| Case | Before: one-texel cap | After: no cap and the floor | Device |
| --- | --- | --- | --- |
| Point light 0.5 m from the surface, facing it | 21.95% | 0.04% | WebGPU |
| Point light 1 m beside the surface | 1.91% | 0.00% | WebGPU |
| Point light 0.5 m beside the surface | 5.43% | 0.00% | WebGPU |
| Point light 0.1 m beside the surface | 2.19% | 0.00% | WebGPU |
| Point light 0.1 m beside it, the 5 x 5 filter | 2.32% | 0.00% | WebGPU |
| Point light 3 m beside the surface | 0.07% | 0.00% | WebGPU |
| The same as the third row, a single-sided material | 0.00% | 0.00% | WebGPU |
| Point light 0.5 m, facing it | not measured | 0.00% | compatibility mode |
| Point light 0.5 m, facing it | not measured | 0.00% | WebGL2 |

The after rows also held 0.10% at the middle of a point light's cube face and 0.04% with the 5 x 5
filter on WebGPU. The before figures ran on WebGPU only, from a local build that combines two
commits: the shadow arithmetic of `2ab681357`, this branch's base, and the rest of the view and
engine from `c68a98671`. That build ran the page's cases at preset High on an 800 x 600 canvas, with
the default biases and the 3 x 3 filter. The before could not run on the other two paths: the
machine's queue held that run past its slot. The three paths share the shader code, and the after
figures cover all three.

Two causes made the headline case dark, and the record names both.

1. A surface that faces the light has no angle to scale: the shader gives it a zero `bias` and a
   zero `normalBias`, whatever the cap and the setting. Raising either to 1 m changed nothing
   there. The half-texel floor is what clears that case; the cap played no part in it.
2. Away from that angle, the one-texel cap clamped the configured biases. This is the cause the
   tile-size experiment shows. With a local, uncommitted patch that put the cap at the filter's
   reach instead of one texel, the same page read 0.00% at 256 texels a side, 3.25% at 1,024 and
   16.58% at 2,048: a finer tile left less bias. That experiment ran on WebGPU, at preset High, on
   a checkout with the view built and the patch applied.

The fix removes the cap for spot and point lights and adds the floor. The facing case reads 0.04%
below half after it, and the beside cases read 0.00%. One path difference is worth recording: at
`edge 3`, compatibility mode and WebGL2 show 11.57% and 10.62% of the sphere's pixels below full
light, against 0.03% on WebGPU. The share in half shadow is 0.00% on all three paths and the lit
frame reads 0.70% dark, so the difference is a soft darkening where the tile's comparison grazes at
a shallow angle, below the half-shadow threshold that this piece judges.

The check's near-shadow walk costs little beside its main walk. The cost page's two new cases light
1,000 and 10,000 boxes with 16 point lights that cast shadows, each box receiving them. The lamps
stand 3 m up, so every gap exceeds the threshold and the walk's calls run without a warning. On
WebGPU, in the queue's quiet window, at a 1-minute load of 7.8 before and after, the check after a
change took 0.70 ms over 1,000 boxes and 6.93 ms over 10,000, against 0.21 ms and 1.82 ms under 16
lamps that cast nothing. A report took 1.45 ms and 11.11 ms, against 0.75 ms and 5.89 ms. The walk
adds 0.49 ms and 5.1 ms, or about 31 ns for each of the 16,000 and 160,000 mesh-and-light pairs that
it tests. A check with no change returns before the walk and stays at 3.3 ns. The four cases without
casting lamps read within noise of the figures that D-453 recorded.

How the data was produced: `tests/pages/local-shadow-near.ts` and its sketch, run through
`bun run test:browser -- local-shadow-near.spec.ts` on Chrome on this computer, on each path. The after
figures ran at head with the change; the before figures ran from the local two-commit build
described above. The sphere's mask comes from the normals view. The cost figures come from
`NULL3D_LIGHTING_COST=1 bun run test:browser -- lighting-cost.spec.ts --workers=1`, in the queue's
quiet window.

## Look

The before frames show rings and speckles of shadow over the whole lit side, worst where the
surface faces the light straight on. The after frames are smooth. The half-texel floor moves a
shadow's contact by half a texel of the light's tile, which no picture in the touched set shows:
the local shadows, the sun's shadows view and the debug views pass all 144 picture tests.

## Decision

A spot or point light's receiver moves by the configured `bias` and `normalBias`, scaled by the
surface's angle to the light, with no texel cap. It also moves at least half a texel toward the
light, whatever the angle, because the tiles compare depths without the sun's receiver plane. The
sun and its hero keep the one-texel cap.

Rejected:

- The cap at one tile texel, the engine's old rule. It clamped the configured biases wherever the
  surface left normal incidence and the tile was fine: the beside cases stayed at 1.02% to 5.43%
  below half, and the finer tile made the facing case worse.
- The cap at the filter's reach, two texels for the 3 x 3 square and three for the 5 x 5. The
  tile-size sweep showed that it still clamped a fine tile: 3.25% at 1,024 texels and 16.58% at
  2,048.
- A receiver plane for the tiles, as the sun uses. The tiles' perspective views make a world plane
  a curve in their depth, so it costs a per-texel reconstruction the fault does not need once the
  configured biases apply.

## Consequences

- `crates/null3d-shaders/wgsl/lib/shadows.wgsl`: `bias_offset` takes the cap and a floor; the sun
  passes one texel and no floor, a spot or point light passes no cap and half a texel.
  `docs/concepts/shadows.md` and the `bias` and `normalBias` docs of a spot or point light say so.
- `debug.view('shadows-local')` and `?view=shadows-local` show the local lights' shadow coverage in
  development builds, on all three paths. A spot light outside its cone is skipped, since its tile
  covers the square around the cone; a browser case puts a surface in that square's corner, with a
  caster on its ray, and fails when the skip is planted out. `docs/api/debug.md` and the develop
  skill list it.
- W1447 names a shadow-casting spot or point light within 1 m of a large receiving mesh, where the
  risk is highest, raised by the scene's lighting check and listed by `scene.lightingReport()`. Two
  core calls measure it: `shadowGap(light, handle)` gives the distance to the mesh's world bounding
  sphere and `worldRadius(handle)` the bounds that make the surface large. A light that lies inside
  those bounds has no measured gap and is not named, so a lamp over a large floor is clean. The
  message shows only a measured distance, as "less than 0.01 m" below the shown precision. The
  check asks a camera that draws the mesh to share a layer with the light, and covers mesh objects,
  not instance batches.
- The 144 picture tests that draw local shadows, the sun's shadows view and the debug views pass
  against their references on this computer's GPU, so no reference moved.
