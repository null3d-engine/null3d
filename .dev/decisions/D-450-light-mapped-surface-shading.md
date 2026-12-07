# D-450: Light-mapped surface shading: direction guard and environment diffuse

Status: decided and built. The guard is in the lit shader on every GPU path, and the option is a
standard material value. Task: none.

Summary: A directional light map's weight mirrors a stored direction that points below the surface
into the surface's hemisphere, and leans a vector shorter than a quarter of unit length toward the
mesh's normal. No stored value then blacks out or breaks a texel, and a well-formed bake draws the
same pixels as with an unguarded weight. A standard material's `environmentDiffuse: false` drops the diffuse light of the
environment, the reflection probes and the probe grid and keeps their reflection, so a light-mapped
room lights its metals with a reflection probe without counting its own light twice.

## Question

Two faults meet on a light-mapped surface.

The direction's weight is a ratio of two half-Lambert terms, the shaded normal's over the mesh
normal's, against the stored direction. With no guard, a stored direction more than 120 degrees from
the mesh's normal fades the baked light, and an opposite one zeroes it. A zero texel normalizes to
a diagonal on an `rgb8` map and to NaN on an `rgba16float` map. A stale or partial direction
payload then draws black rectangles or broken pixels. How does the weight keep the baked light for
every stored value, and keep a well-formed bake's look?

A light map holds diffuse light, and a metal has no diffuse color, so an indoor metal takes no light
from its map. A reflection probe over the room gives it the room. The light-mapped surfaces in the
probe's box then take the probe's diffuse light as well as their map's, which counts the room's
light twice. `envIntensity: 0` drops the double count, and their gloss with it. How does a
light-mapped surface keep its reflection without the second diffuse share?

## Rule

- A well-formed bake, a unit direction in the surface's hemisphere at each lit texel, draws the
  same pixels as with an unguarded weight, on every GPU path. Three well-formed cases still reach
  the guard's other steps, and the record names them with their figures.
- Without a normal map, no stored direction changes the baked light. With a normal map, the weight
  stays defined and bounded for every stored value, on `rgb8` and `rgba16float` maps.
- The default stays three.js's: a light-mapped surface takes the environment's diffuse light too. The
  option costs a material that leaves it out nothing.
- The shader meets the WebGL2 rules: no struct value leaves half precision's range (hard rule 23), no
  name starts with `gl` (hard rule 26), and the change adds no uniform array read and no run-time
  text (hard rules 21 and 33).

## Data

The weight at each case, worked out in double precision by the shader's steps. "Unguarded" is the
weight with no guard, with a floor of a quarter on the bake's term and a cap of 2.5.

| Case | Stored length | Unguarded | Guarded |
| --- | --- | --- | --- |
| A well-formed unit direction in the hemisphere, any normal map | 1 | r | r, the same bits |
| Exactly against the normal, no normal map | 1 | 0 | 1 |
| 150 degrees from the normal, no normal map | 1 | 0.268 | 1 |
| Zero, `rgb8` (0.006 on each axis), upward surface | 0.010 | 1 | 1 |
| Zero, `rgba16float`, any surface | 0 | NaN | 1 |
| The back face of a double-sided material, light 30 degrees off the front normal | 1 | 0.268 | 1 |
| 2 degrees under the surface's plane, normal map turned 30 degrees toward it | 1 | 1.523 | 1.478 |
| 5.7 degrees under the plane, the same normal map | 1 | 1.567 | 1.441 |
| 10 degrees under the plane, the same normal map | 1 | 1.624 | 1.400 |
| A 55/45 filter blend of two directions 10 degrees above the plane, the same normal map | 0.200 | 1.070 | 1.041 |
| A 60/40 blend of the same pair | 0.263 | 1.172 | 1.172 |

The rows from the back face down are bakes that a renderer makes on purpose. A double-sided
material's back face turns the mesh's normal toward the camera, so a bake for the front lies below
it; the unguarded weight dims the back face to a quarter, and the guard gives it the front's light. Smoothed normals
on a low-polygon mesh, under a low sun, leave grazing directions a few degrees under the
interpolated normal's plane, and the mirror lowers a normal map's highlight there by up to a tenth.
A blend shorter than a quarter leans a little toward the normal, which softens the relief by a few
hundredths.

The regression fixture on an Apple M3 Max in Chrome for Testing 156.0.8078.80, on WebGPU,
compatibility mode and WebGL2, with the guard and with the unguarded weight put back for one run.
Each figure is the mean 8-bit level of a 5 by 5 pixel block, the same on each channel; the lit band
draws 93 on every path. The step is the largest change of one pixel between the map with its
direction and the plain map, over every pixel of the map quad.

| Block, map with its direction | Unguarded, WebGPU / compat / WebGL2 | Guarded, WebGPU / compat / WebGL2 |
| --- | --- | --- |
| Exactly against the normal, both encodings | 0.1 / 0.1 / 0.2 | 93.0 / 93.4 / 93.3 |
| 150 degrees from the normal, both encodings | 48.4 / 48.5 / 48.4 | 92.9 / 93.3 / 93.3 |
| Zero direction, `rgb8` | 93.0 / 93.6 / 93.3 | 93.0 / 93.6 / 93.3 |
| Zero direction, `rgba16float` | 142.8 / 143.4 / 143.1 | 93.0 / 93.6 / 93.3 |
| Largest pixel step without the grid, both encodings | 93 / 94 / 94 | 0 / 0 / 0 |
| Largest pixel step under the probe grid, `rgb8` / `rgba16float` | 24 / 28, 24 / 29, 24 / 29 | 0 / 0 / 0 |

The unguarded weight draws a half-float zero direction 2.5 times too bright rather than black: on
Metal and in ANGLE, `max` and `min` return the other operand of a NaN, so the weight lands on its
cap.

`lightmap-direction.spec.ts` on the same paths, unguarded and guarded. The share of pixels that the
well-formed direction moves from the plain map does not change, to the hundredth of a per cent. The
frame that reads the radiance as a direction, which points into the quad, is mirrored by the guard,
so it moves fewer pixels, and both shares stay far above the test's floor of 2%.

| Share | Unguarded, WebGPU / compat / WebGL2 | Guarded |
| --- | --- | --- |
| Well-formed direction from plain | 28.52% / 28.71% / 28.68% | 28.52% / 28.71% / 28.68% |
| Radiance as direction from the well-formed direction | 60.22% / 60.20% / 60.20% | 37.86% / 37.55% / 37.55% |
| Radiance as direction from plain | 58.74% / 58.76% / 58.76% | 13.78% / 13.56% / 13.58% |

The option, on the same paths. A white matte quad and a white metal take the first band's light
map, under a reflection probe that captures a glowing panel, and then under a probe grid of even
light.

| Figure | WebGPU / compat / WebGL2 |
| --- | --- |
| The probe's addition to the matte quad with `environmentDiffuse: false`: its gloss | 3.3 / 3.2 / 3.3 |
| The probe's addition to the matte quad by default: its gloss and its diffuse light | 123.1 / 123.2 / 123.7 |
| The grid's addition over the option, by default | 72.0 / 72.4 / 72.3 |
| The metal under the probe, without and with the option | 253.3 and 253.4 / 253.4 and 253.5 / 253.3 and 253.5 |

The baked light demo with the probe and the two metals, on this Mac: its first frame comes 1.18
to 1.76 s after the page opens on WebGPU and 1.19 to 1.33 s on WebGL2, over four cold starts each
in a new browser profile against this checkout's dev server, at a load average of 17 to 18. The
setup, with the bake, ends 0.83 to 1.53 s after the page opens. The demo draws six shader words, and
the examples' list holds all six.

How the data was produced: `bun run test:browser lightmap-regression.spec.ts lightmap-direction.spec.ts`
through the job queue, once with the guard and once with the unguarded weight in `lit.wgsl` and its
shader modules built again; the weights table by a script that runs the shader's steps in double
precision.

## Look

The guard looks better wherever it acts, and looks the same elsewhere. A faulted direction draws the
plain map's light: the fixture's opposed block draws 93, where the unguarded weight draws it black
(0.1), and a half-float zero direction draws 93, where the unguarded weight draws it 2.5 times too
bright (143). A well-formed bake draws the same pixels. With a normal map, the mirror lowers a
highlight from a grazing direction under the plane by up to a tenth; the relief still faces the
bake's light.

The option looks better on a light-mapped surface under a probe. In the baked light demo, the
room's light-mapped surfaces lie in the probe's box. With the default, the probe adds its diffuse
light to the bake's: on this Mac's WebGPU picture the room's mean level rises from 80 to 100, the
shaded floor from 37 to 58 and the far wall from 97 to 122, while the sun's patch on the floor moves
from 148 to 156. The sun-to-shade contrast falls from 4.0 to 2.7, and the bake reads washed out.
With `environmentDiffuse: false` the room keeps the bake's light and contrast, and the brass vase
and the steel ball reflect it.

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
`n`, so `|v|` is at least 0.25/√2 for every stored value and the division never meets zero. `n·u`
is then 0 or more, so the bake's term is at least a half and the weight lies from 0 to 2. Without
a normal map `s` equals `n` and the weight is exactly 1. For a unit direction in the hemisphere the
mirror and the lean add zero, so a well-formed bake takes the unguarded weight's arithmetic. A floor
on the bake's term or a cap on the weight would never bind, so the weight has neither.

`environmentDiffuse` is row flag bit 18, `NO_ENVIRONMENT_DIFFUSE`, which `set` changes. The lit
shader multiplies the diffuse part of the surrounding light by zero where the bit is set, and by
one elsewhere. The surrounding light is the environment's, the reflection probes' and the probe
grid's irradiance, and the light through a thin surface's back. Their reflection and its
multiple-scattering term stay. The bit is read where the shader already reads the row's flags, so a
material without it runs the same code with a factor of one. A sheen keeps its environment term,
which is a reflection lobe that reads the irradiance. A coat or a sheen takes no light map anyway.

Rejected:

- Lean, then mirror. A stored vector of length 0.125 that points straight into the surface leans
  by 0.125 along `n` and cancels to zero, and the normalize returns NaN. A floor on the leaned
  length with a fallback to `n` mends that one input. Mirroring first leaves no input that cancels,
  and needs no second branch.
- Treating every direction as up, or dropping the direction where it looks wrong. That throws away
  the relief of a well-formed bake's grazing light, which the weight exists to show.
- Keeping the unguarded weight and relying on the loader's warnings. The warnings run in a
  development build alone. A production page with a stale payload would still draw black.
- `envIntensity: 0` on the light-mapped surfaces. It drops the double count and the room's gloss
  with it, so a varnished floor or a painted wall reads as chalk beside the reflecting metal.
- Dropping the environment's diffuse light on every light-mapped surface by default. three.js adds
  the two, and a light map baked without the sky's light needs it. The option keeps a port's look.

## Consequences

- `crates/null3d-shaders/wgsl/lit.wgsl` holds the guard and the flag's factor, and
  `crates/null3d-render/src/materials.rs` and `crates/null3d-wasm/src/constants.rs` hold the bit.
  `packages/engine/src/scene/resources.ts` takes `environmentDiffuse` at creation and in `set`.
- `tests/image/lightmap-regression.spec.ts` draws a light map whose direction points exactly
  against the surface in one block and 150 degrees from it in another, with a block of zero-length
  directions and a block of zero radiance, in `rgb8` and `rgba16float`, on WebGPU, compatibility
  mode and WebGL2. Each faulted block draws as the plain map's, with the plain lit builds and with
  the probe grid's builds. A metal under a probe takes its reflection, and a matte surface with the
  option keeps its gloss and drops the probe's and the grid's diffuse light.
- The baked light demo puts a reflection probe over its room, two metal props on a layer that the
  probe leaves out, and `environmentDiffuse: false` on the room's light-mapped materials.
- `guides/baked-light-data` gives the weight's formula, the guard and "Indoor metals" with a worked
  example. `api/materials`, `api/assets`, `concepts/environment`, `concepts/lighting`, `api/lights`,
  the develop skill and the three.js mapping state the option, the guard and that `envIntensity`
  scales the probes too. [D-448](D-448-light-map-inspector-and-direction-warning.md) states the
  weight as this record's.
