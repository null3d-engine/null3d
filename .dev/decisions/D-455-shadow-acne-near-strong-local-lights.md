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
filter on WebGPU. The before figures are WebGPU's. The view's first run read WebGPU, and the machine's queue held
the same run on the other two paths past its slot. The three paths share the shader code, and the
after figures below cover all three.

The tile size names the cause. With the bias capped at the filter's reach instead of one texel,
the same case read 0.00% at 256 texels a side, 3.25% at 1,024 and 16.58% at 2,048. A finer tile
left less bias, so the cap, not the near plane or the map's precision, caused the acne.

Raising `bias` or `normalBias` to 1 m under the one-texel cap changed nothing: the same 21.95%
below half and 50.94% below full light. That is the cap clamping them.

How the data was produced: `tests/pages/local-shadow-near.ts` and its sketch, run through
`bun run test:browser -- local-shadow-near.spec.ts` on this Mac's Chrome, on each path, at head
with the change. The before figures are the same page at the head before the shader change, with
the view already built. The sphere's mask comes from the normals view.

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

- The cap at one tile texel, the engine's old rule. It left 21.95% of the lit pixels in half shadow
  at 0.5 m and 16.58% with a 2,048-texel tile.
- The cap at the filter's reach, two texels for the 3 x 3 square and three for the 5 x 5. It left
  3.29% at 0.5 m and 16.58% with the finer tile, so the fine-tile fault remained.
- A receiver plane for the tiles, as the sun uses. The tiles' perspective views make a world plane
  a curve in their depth, so it costs a per-texel reconstruction the fault does not need once the
  configured bias applies.

## Consequences

- `crates/null3d-shaders/wgsl/lib/shadows.wgsl`: `bias_offset` takes the cap and a floor; the sun
  passes one texel and no floor, a spot or point light passes no cap and half a texel.
  `docs/concepts/shadows.md` and the `bias` and `normalBias` docs of a spot or point light say so.
- `debug.view('shadows-local')` and `?view=shadows-local` show the local lights' shadow coverage in
  development builds, on all three paths. `docs/api/debug.md` and the develop skill list it.
- W1447 names a shadow-casting spot or point light within 1 m of a large receiving mesh, where the
  risk is highest, raised by the scene's lighting check and listed by `scene.lightingReport()`. A
  new core call, `shadowGap(light, handle)`, measures the gap.
- The 144 picture tests that draw local shadows, the sun's shadows view and the debug views pass
  against their references on this Mac's GPU, so no reference moved.
