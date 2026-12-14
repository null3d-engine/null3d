# D-457: Light-mapped surface shading: direction guard and environment diffuse

Status: decided and built. The guard is in the lit shader on every GPU path, and the option is a
standard material value. Task: none.

Summary: A directional light map's weight mirrors a stored direction below the surface into its
hemisphere, then leans a short vector toward the mesh's normal. No stored value then blacks out a
texel, and a well-formed bake draws as with no guard. A standard material's `environmentDiffuse:
false` drops the diffuse light of the environment, the probes and the probe grid, and keeps their
reflection. A light-mapped room then lights its metals with a reflection probe and does not count
its own light twice.

## Question

Two faults meet on a light-mapped surface.

The direction's weight is a ratio of two half-Lambert terms: the shaded normal's over the mesh
normal's. With no guard, a stored direction more than 120 degrees from the mesh's normal fades the
baked light, and an opposite one zeroes it. A zero texel normalizes to a diagonal on an `rgb8` map
and to NaN on an `rgba16float` map.

A stale or partial direction payload then draws black rectangles or broken pixels. How does the
weight keep the baked light for every stored value, and keep a well-formed bake's look?

A light map holds diffuse light, and a metal has no diffuse color. So an indoor metal takes no light
from its map, and a reflection probe over the room must give it the room. The light-mapped surfaces
in the probe's box then take the probe's diffuse light as well as their map's. That counts the
room's light twice.

Setting `envIntensity: 0` on those surfaces drops the double count, and their gloss with it. How
does a light-mapped surface keep its reflection without the second diffuse share?

A bake can encode a crevice or an end face at a few sRGB steps. At the venue's light those texels
draw black, and the patch looks like a missing light map. A material that cannot be baked again
needs the renderer to keep its darkest texels visible. What gives them a least light, without
changing the default look?

## Rule

- A well-formed bake draws the same pixels as with no guard, on every GPU path. Such a bake has a
  unit direction in the surface's hemisphere at each lit texel. Three bakes that a renderer makes on
  purpose fall outside it, and the record gives their figures.
- Without a normal map, no stored direction changes the baked light. With a normal map, the weight
  stays defined and bounded for every stored value, on `rgb8` and `rgba16float` maps.
- The default stays three.js's: a light-mapped surface takes the environment's diffuse light too.
  The option costs nothing on a material that does not set it.
- A material may give its light map a least radiance, in the file's decoded light, and 0 keeps
  today's pixels. The floor applies to each channel after the file's scale and before the light map
  intensity and the direction's weight. A material created with the option writes the floor at
  creation, and every later write sends it again, whatever the map's file scale.
- A light map's report counts the texels at or below the byte-8 floor apart from the near-black
  ones. The count judges the stored encoding step, since the map's scale multiplies both values. It
  takes the venue's calibrated line as `minRadiance`. A dim exposure can draw the byte-8 step black,
  so a map that passes the default near-black line can still show black patches.
- The pixel probe reports the material's least radiance and the radiance after it. It names
  near-black radiance from the floored value. A texel that the frame lifts is then not a cause that
  the probe gives for a dark surface.
- The shader meets the WebGL2 rules. No struct value leaves half precision's range (hard rule 23),
  and no name starts with `gl` (hard rule 26). The change adds no uniform array read and no run-time
  text (hard rules 21 and 33).

## Data

The weight at each case, worked out in double precision by the shader's steps. "Unguarded" is the
weight with no guard, with a floor of a quarter on the bake's term and a cap of 2.5.

| Case | Stored length | Unguarded | Guarded |
| --- | --- | --- | --- |
| A well-formed unit direction in the hemisphere, any normal map | 1 | r | r, the same bits |
| Exactly against the normal, no normal map | 1 | 0 | 1 |
| 150 degrees from the normal, no normal map | 1 | 0.268 | 1 |
| Zero, `rgb8` (0.006 on each axis), upward surface, no normal map | 0.010 | 1 | 1 |
| Zero, `rgb8`, upward surface, normal map turned 30 degrees either way | 0.010 | 0.768 to 1.134 | 0.927 to 0.939 |
| Zero, `rgba16float`, any surface, no normal map | 0 | NaN | 1 |
| Zero, `rgba16float`, normal map turned 30 degrees | 0 | NaN | 0.933 |
| The back face of a double-sided material, light 30 degrees off the front normal | 1 | 0.268 | 1 |
| 2 degrees under the surface's plane, normal map turned 30 degrees toward it | 1 | 1.523 | 1.478 |
| 5.7 degrees under the plane, the same normal map | 1 | 1.567 | 1.440 |
| 10 degrees under the plane, the same normal map | 1 | 1.624 | 1.400 |
| A 55/45 filter blend of two directions 10 degrees above the plane, the same normal map | 0.200 | 1.070 | 1.041 |
| A 60/40 blend of the same pair | 0.263 | 1.172 | 1.172 |

A zero direction leans to the mesh's normal. Under a normal map it then weights `(1 + s·n) / 2`,
and the relief shades as under light from straight above the surface. The lean uses the mesh's
normal, not the shaded normal: against the shaded normal the weight's denominator becomes `1 + n·s`
after normalization, which gives `2 / (1 + n·s)`. That brightens every relief valley and inverts the
relief.

The rows from the back face down are bakes that a renderer makes on purpose:

- The back face. A double-sided material turns the mesh's normal toward the camera on its back face,
  so a bake for the front lies below it. The unguarded weight dims the back face to a quarter, and
  the guard gives it the front's light.
- A grazing direction. Under a low sun, smoothed normals on a low-polygon mesh leave directions a
  few degrees under the plane. The mirror lowers a normal map's highlight there. The drop grows with
  the angle under the plane: 3% at 2 degrees, 8% at 5.7 degrees and 14% at 10 degrees.
- A short blend. A blend shorter than a quarter leans a little toward the normal, which softens the
  relief by a few hundredths.

The regression fixture ran on an Apple M3 Max in Chrome for Testing 156.0.8078.80. It ran on WebGPU,
compatibility mode and WebGL2, once with the guard and once with the unguarded weight. Each figure
is the mean 8-bit level of a 5 by 5 pixel block, the same on each channel. The lit band draws 93 on
every path.

The step is the largest change of one pixel between the map with its direction and the plain map. It
covers every pixel of the map quad.

| Block, map with its direction | Unguarded, WebGPU / compat / WebGL2 | Guarded, WebGPU / compat / WebGL2 |
| --- | --- | --- |
| Exactly against the normal, both encodings | 0.1 / 0.1 / 0.2 | 93.0 / 93.4 / 93.3 |
| 150 degrees from the normal, both encodings | 48.4 / 48.5 / 48.4 | 92.9 / 93.3 / 93.3 |
| Zero direction, `rgb8` | 93.0 / 93.6 / 93.3 | 93.0 / 93.6 / 93.3 |
| Zero direction, `rgba16float` | 142.8 / 143.4 / 143.1 | 93.0 / 93.6 / 93.3 |
| Largest pixel step without the grid, both encodings | 93 / 94 / 94 | 0 / 0 / 0 |
| Largest pixel step under the probe grid, `rgb8` / `rgba16float` | 24 / 28, 24 / 29, 24 / 29 | 0 / 0 / 0 |


The unguarded weight draws a half-float zero direction 2.5 times too bright, not black. On Metal and
in ANGLE, `max` and `min` return the other operand of a NaN. The weight then lands on its cap.

The direction test, `lightmap-direction.spec.ts`, ran on the same paths, unguarded and guarded. The
well-formed direction moves the same share of pixels from the plain map, to the hundredth of a per
cent. One frame reads the radiance as a direction, which points into the quad. The guard mirrors it,
so it moves fewer pixels, and both of its shares stay far above the test's floor of 2%.

| Share | Unguarded, WebGPU / compat / WebGL2 | Guarded |
| --- | --- | --- |
| Well-formed direction from plain | 28.52% / 28.71% / 28.68% | 28.52% / 28.71% / 28.68% |
| Radiance as direction from the well-formed direction | 60.22% / 60.20% / 60.20% | 37.86% / 37.55% / 37.55% |
| Radiance as direction from plain | 58.74% / 58.76% / 58.76% | 13.78% / 13.56% / 13.58% |

The option ran on the same paths. A white matte quad and a white metal take the first band's light
map. They sit under a reflection probe that captures a glowing panel, and then under a probe grid of
even light.

| Figure | WebGPU / compat / WebGL2 |
| --- | --- |
| The probe's addition to the matte quad with `environmentDiffuse: false`: its gloss | 3.3 / 3.2 / 3.3 |
| The probe's addition to the matte quad by default: its gloss and its diffuse light | 123.1 / 123.2 / 123.7 |
| The grid's addition over the option, by default | 72.0 / 72.4 / 72.3 |
| The metal under the probe, without and with the option | 253.3 and 253.4 / 253.4 and 253.5 / 253.3 and 253.5 |

The least radiance ran on the same paths. The fixture's zero block and a block of two sRGB steps
draw 33.6 with a least radiance of 0.05. The figure holds whether the sketch gives the option at
creation, with `set` or with `setUniform`.

It holds on an 8-bit map at scale 4 and its half-float copy too. The floor is decoded light over
pi, as the white matte surface draws it: sRGB level 34. Without the option the two-step block draws
under one level.

The relief quads ran on the same paths, under a normal map tilted 45 degrees. The first band's
halves draw 86.3 to 86.4 along the normal and 95.3 to 95.7 at 30 degrees. Each half of the second
band differs from the first band's half beside it by at most 2 per pixel, the two places' dither.

One run stored the normal in place of the 150-degree direction, which is how a guard that took the
normal draws that half. There the 150-degree half differs by 11 to 12.

The probes of the fixture's grid all hold the same light, so the grid adds the same light
everywhere. Between squares of 16 pixels over the relief quads and the map quad, its light differs
by 0.16 to 0.26% on the three paths. The grid's diffuse light takes the place of the room probe's
brighter light, so every quad darkens under it. The map quad darkens by 0.76 to 0.77 of its light
under the grid, and each relief quad by 0.22.

The test reads every path with 16-bit floats of scene color. WebGPU's default scene color,
`rg11b10ufloat`, is written by rounding toward zero on this computer's GPU. A smooth light then bands by
one step of that format: at `?scene-format=rg11b10`, the `rgb8` relief quad's squares differ by
2.1%. The fixture's figures above were drawn at that default, and 16-bit floats move WebGPU's by at
most 0.6 levels.

The baked light demo, with the probe and the two metals, started four times cold on each path on the
same Mac. Each start opened the examples page at `?demo=baked-light` from `bun run dev`, in a new
browser profile, at a load average of 17 to 18. The first frame came 1.18 to 1.76 s after the page
opened on WebGPU, and 1.19 to 1.33 s on WebGL2. The setup, with the bake, ended 0.83 to 1.53 s after
the page opened.

The demo draws six shader words, and the examples' list holds all six.

How the data was produced: `bun run test:browser lightmap-regression.spec.ts
lightmap-direction.spec.ts` ran through the job queue. It ran once with the guard, and once with the
unguarded weight in `lit.wgsl` and the shader modules built again. A script that runs the shader's
steps in double precision gave the weights table. The demo's start came from its page's readiness
marks, and its shader words from `bun tools/shader-permutations.ts`.

## Look

The guard looks better wherever it acts, and looks the same elsewhere. A faulted direction draws the
plain map's light. The fixture's opposed block draws 93, where the unguarded weight draws it black
(0.1). A half-float zero direction draws 93, where the unguarded weight draws it 2.5 times too
bright (143).

A well-formed bake draws the same pixels. With a normal map, the mirror lowers a highlight from a
grazing direction under the plane, by 3 to 14% in the table's cases. The relief still faces the
bake's light.

The option looks better on a light-mapped surface under a probe. In the baked light demo, the room's
light-mapped surfaces lie in the probe's box. With the default, the probe adds its diffuse light to
the bake's, and the bake reads washed out. The demo's WebGPU picture on the same Mac gives these
mean 8-bit levels:

| Region | `environmentDiffuse: false` | Default |
| --- | --- | --- |
| The whole picture | 80.1 | 99.7 |
| The shaded floor | 37.4 | 58.3 |
| The far wall | 97.4 | 122.2 |
| The sun's patch on the floor | 148.2 | 155.5 |
| The sun's patch over the shaded floor, a ratio of levels | 4.0 | 2.7 |

With the option, the room keeps the bake's light and contrast, and the brass vase and the steel ball
reflect it.

## Decision

The weight runs in four steps on the stored vector `d`, with the mesh's interpolated normal `n` and
the shaded normal `s`:

```text
m = d - 2 min(n·d, 0) n
v = m + max(0.25 - |d|, 0) n
u = v / |v|
weight = (1 + s·u) / (1 + n·u)
```

The mirror comes first. After it, `n·m` is 0 or more, and the lean adds a length of 0 or more along
`n` too. So `|v|` is at least 0.25/√2 for every stored value, and the division never meets zero. The
term `n·u` is then 0 or more, so the bake's term is at least a half and the weight lies from 0 to 2.

Without a normal map, `s` equals `n` and the weight is exactly 1. For a unit direction in the
hemisphere, the mirror and the lean add zero. A well-formed bake then takes the unguarded weight's
arithmetic. A floor on the bake's term or a cap on the weight would never bind, so the weight has
neither.

The option `environmentDiffuse` is row flag bit 18, `NO_ENVIRONMENT_DIFFUSE`, which `set` changes.
The lit shader multiplies the diffuse part of the surrounding light by zero where the bit is set,
and by one elsewhere. That light is the irradiance of the environment, the reflection probes and the
probe grid, and the light through a thin surface's back. Their reflection and its
multiple-scattering term stay.

The option keeps the screen-space bounce light, which comes from the surfaces on screen. Where a
bake holds the room's bounced light, the bounce light adds it a second time. Where that shows,
`quality.set({ bounceRays: 0 })` turns it off for the page.

In the baked light demo the bounce light changes about 0.1% of the pixels, so the demo keeps it. A
scene with a probe grid draws no bounce light.

The shader reads the bit where it already reads the row's flags. A material without the bit runs the
same code with a factor of one. A sheen keeps its environment term, which is a reflection lobe that
reads the irradiance. A coat or a sheen takes no light map anyway.

The option `lightMapMinRadiance` is one float in the row's volume vec4f, after the two map layers.
It holds the least radiance divided by the bake's scale. The floor therefore counts in the file's
decoded light, and a map of another scale keeps it.

The engine writes the value at creation, in `set` and in `setUniform`, and again with a new map's
scale in `setMaps`. The shader takes each channel's maximum of the decoded sample and the row value,
above 0 alone. At 0 the sample passes as it is, so a half-float map's small negative texels stay.
The light-map debug view applies the same floor, so it shows the light that the surface draws.

Rejected:

- Lean, then mirror: a stored vector of length 0.125 that points straight into the surface cancels
  to zero. The normalize then returns NaN. A floor on the leaned length with a fallback to `n` mends
  that one input. Mirroring first leaves no input that cancels, and needs no second branch.
- Treating every direction as up, or dropping the direction where it looks wrong. That throws away
  the relief of a well-formed bake's grazing light, which the weight exists to show.
- Keeping the unguarded weight and relying on the loader's warnings. The warnings run in a
  development build alone. A production page with a stale payload would still draw black.
- Setting `envIntensity: 0` on the light-mapped surfaces. It drops the double count and the room's
  gloss with it. A varnished floor or a painted wall then reads as chalk beside the reflecting
  metal.
- Dropping the environment's diffuse light on every light-mapped surface by default. three.js adds
  the two, and a light map baked without the sky's light needs it. The option keeps a port's look.

## Consequences

- The lit shader, `crates/null3d-shaders/wgsl/lit.wgsl`, holds the guard and the flag's factor. The
  row flag lives in `crates/null3d-render/src/materials.rs` and
  `crates/null3d-engine/src/constants.rs`. The engine's `packages/engine/src/scene/resources.ts` takes
  `environmentDiffuse` at creation and in `set`.
- The regression test, `tests/image/lightmap-regression.spec.ts`, draws a light map with faulted
  blocks. One direction points exactly against the surface and one points 150 degrees from it. Two
  blocks hold zero-length directions, and one holds zero radiance.
- The test draws `rgb8` and `rgba16float` maps on WebGPU, compatibility mode and WebGL2, with and
  without the probe grid. Each faulted block draws as the plain map's. A metal under a probe takes
  its reflection, and a matte surface with the option keeps only its gloss from the probe and the
  grid.
- The test also draws the first two bands under a normal map tilted 45 degrees. There each faulted
  half of the second band draws every pixel as its mirror image beside it. The 150-degree half must
  draw as the 30-degree half, so a guard that gave a faulted texel the mesh's normal fails. The
  check reads the frames without the probe grid, under which the two halves draw only about 4 apart.
- The test reads every path with 16-bit floats of scene color. An even probe grid must add the same
  light over each relief quad and the map quad, within half a per cent. Its light takes the place
  of the room probe's diffuse light, and must change each quad's light by a tenth at least. A grid
  that lights nothing leaves the probe's light, which the first check alone reads as even.
- A material's least radiance lifts the fixture's zero and near-black blocks to one level. It is
  given at creation on the map's own file scale, with `set` and with `setUniform`, and through an
  8-bit map at scale 4 and its half-float copy. The light-map debug view draws the floored value in
  its plain view. The pixel probe reads the floor and the floored radiance on the material that the
  fixture creates with it, and the frame draws the floored block.
- `packages/baked-light/stats.js` counts the texels at or below the byte-8 floor as `dimmest`. The
  report prints that share, and `packages/cli/src/assets/lightmap-report.test.ts` checks a map with
  a texel at each side of the floor.
- Each load of the fixture's map, in both encodings, warns with the codes of
  [D-456](D-456-light-map-diagnostics-and-warning-codes.md) and the fixture's counts. W1440 counts
  576 of 8,192 radiance texels, and W1441 counts 180 of 2,048 direction texels.
- The baked light demo puts a reflection probe over its room and two metal props on a layer that the
  probe leaves out. The room's light-mapped materials take `environmentDiffuse: false`.
- The guide `guides/baked-light-data` gives the weight's formula, the guard and "Indoor metals" with
  a worked example. Other pages state the option, the guard and that `envIntensity` scales the
  probes too. They are `api/materials`, `api/assets`, `concepts/environment`, `concepts/lighting`
  and `api/lights`, with the develop skill and the three.js mapping.
- [D-448](D-448-light-map-inspector-and-direction-warning.md) and
  [D-258](D-258-directional-light-maps.md) state the weight as this record's.
