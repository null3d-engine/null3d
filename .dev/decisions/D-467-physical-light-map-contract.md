# D-467: The engine's contract for a physical light map bake

Status: decided and built. The encoder takes an explicit scale, the direction tool turns a z-up
light list, the guide states the formula and the direction choice, and the tests cover the
percentile, the scale and a render round trip. The choice of baker is the baker's own: this record
states what the engine reads, not what a baker must store.

Summary: A physical bake holds E/pi, so the game sets `lightMapIntensity` to pi and
`environmentDiffuse: false`; a matte dielectric then draws `diffuse color × map value × scale`. A
map with a caustic tail takes an explicit `--scale`, because the atlas peak bounds the scale. The
direction is the geometry-weighted sum of the unit vectors toward the lights with each range cut,
in the glTF y-up frame, and a baker's direction may turn from the tool's by a median of at most 1
degree and a 99th percentile of at most 5 degrees. The engine reads format version 2.

## Question

A baker outside the engine writes a linear radiance EXR as E/pi and a direction. Which choices does
the engine fix for that output, which does the game pipeline own, and what must a baker follow so
the engine reads its file as it intends?

## Rule

- **Brightness.** The lit shader draws
  `L_out = diffuse color × (1/pi) × map value × scale × lightMapIntensity × direction weight × (1 - F_spec) × occlusion × exposure`.
  The map value is the sRGB-decoded texel of an `rgb8` map; an `rgba16float` map stores the value
  times the scale. `diffuse color` is the base color times `(1 - metalness)`. `F_spec` is the
  specular layer's share of the light. The direction weight is 1 without a direction map, and 1
  where the shaded normal equals the bake's normal.
- **Intensity.** A map that holds E/pi takes `lightMapIntensity` of pi, which gives a matte surface
  `diffuse color × map value × scale`. A map that holds irradiance takes 1. The engine does not
  detect the unit.
- **Metals.** A full-metal texel stores zero. The engine's diffuse color is zero at metalness 1, so
  the map adds nothing there. A partial metal stores the incident field; the engine's
  `(1 - metalness)` factor scales it, so a baker does not pre-multiply by the metalness.
- **Other light.** The engine adds the scene's ambient and hemisphere lights, and the environment's,
  the probes' and the probe grid's diffuse light unless the material sets `environmentDiffuse:
  false`. A scene lit only by the bake sets no ambient or hemisphere intensity and gives each
  light-mapped material `environmentDiffuse: false`. The map's specular-origin light is incident
  light that the diffuse layer answers, so the surface's live gloss is not a second count of it.
- **Encoder normalisation.** The scale is at least the atlas's peak, so no value lies above 1 in
  the normalised map. The default maps the 99.9 percentile of the atlas's brightest channel to 0.9
  when that mapping needs the larger scale. A caustic tail is the peak, so a robust percentile does
  not escape it: the peak sets the scale, the typical light moves down the curve, and the median lit
  texel can fall below the encoder's byte floor. An explicit scale in the bake's units takes the
  place of the peak bound, so the typical light keeps the byte range and the caustic clips. Every
  covered texel keeps at least the light of sRGB byte 8.
- **Encoder mask.** The chart mask takes every visible primitive in the model's default scene that
  carries the chosen UV set. `--include <node>` restricts it to the named scene nodes, and a name
  that matches no drawn node is refused. The percentile, the zero fill and the uniqueness check use
  the restricted union.
- **Direction.** A direction is one unit vector per texel from the surface toward the light, in the
  model's glTF world frame, which is y-up, as three signed bytes each axis times 127, with rows in
  the radiance's order. The tool's default sums the unit vectors toward the lights that reach the
  texel, weighted by luminance, cosine, distance falloff, spot cone and area, with each light cut at
  its range. That is the contract for a map that the same lights baked. `--no-range-cut` matches a
  bake that ignored ranges. A light list in z-up takes `--lights-axis z-up`.
- **Tolerance.** A baker's direction and the tool's output may differ by a median of at most 1
  degree and a 99th percentile of at most 5 degrees over the lit texels. A byte rounds by less than
  half a degree.
- **Reader.** The engine reads format version 2. The first payload row is the row that a mesh
  samples at v = 0. `requires` must be absent or empty, because the format has no required
  feature; `generator` and `extras` are informational. A texel outside the light map coordinates is
  zero, and the load pads each lit island. The encoder keeps the EXR's size, at most 4,096 texels a
  side. A direction payload may be half the radiance's sides, which is the second mip level.

## Data

- `cargo test -p null3d-assets-wasm --lib lightmap` passed 18 tests. The synthetic 64 x 64 map has
  eight caustic texels, 0.2 per cent of the atlas, at 100 beside a dim background. At the default
  and the 99.5 percentile alike, the atlas peak sets the scale, the median's byte lies below byte 8,
  and the floor's lift moves its light more than 1.5 times the EXR's value. An explicit scale of
  0.05 restores the median within one sRGB step, and the caustic clips. A 64 x 64 analytic
  point-light field, taken as a baker's direction file, turns from the tracer's output by a median
  of at most 1 degree and a 99th percentile of at most 5 degrees.
- `bun test packages/cli/src/assets/lightmap.test.ts` passed 39 tests. On the committed Cycles EXR,
  whose single 5000 spike is 0.13 per cent of the atlas, the peak bounds the scale at the default
  and the 99.5 percentile alike, so the median's byte falls below byte 8. An explicit scale of 4.5
  restores it within one step. The tests also read point, spot and area lights with ranges, cut a
  spot at its range, match a z-up light list to its y-up copy byte for byte, and restrict the mask
  to a named node so the other node's half stays zero.
- `NULL3D_PRODUCTION_PAGES=skip NODE_OPTIONS=--conditions=null3d-source bunx playwright test image/lightmap-physical.spec.ts`
  passed on the real GPU in three paths. The page encodes the committed EXR twice through the
  asset tool, once at an explicit scale of 1 as `rgba16float` and once at an explicit scale of 4.5
  as `rgb8`, loads both at an intensity of pi and compares the frames. The mean difference was 0.094,
  0.078 and 0.078 of an 8-bit step on WebGPU, compatibility mode and WebGL2, the largest was 3, 1
  and 1 steps, and 0.00 per cent of pixels changed on every path. 62.2 per cent of the frame was
  lit.

## Decision

- The engine documents the formula, the pi intensity and the environment terms.
- The encoder keeps 99.9 as its default and takes an explicit scale. A caustic tail uses the
  explicit scale, because the peak bounds the percentile's scale.
- The direction tool's range-cut sum is the drop-in contract, and `--no-range-cut` matches an older
  map.
- The tolerance is 1 degree at the median and 5 degrees at the 99th percentile.

Rejected:

- A default of 99.5 for every map. It changes ordinary bakes and the committed fixture, whose
  brightest texels are the light itself.
- A robust percentile for a caustic tail. The atlas peak bounds the scale, so every percentile
  leaves the median below the floor.
- Detecting a physical map in the encoder. The file does not say whether a bright texel is a
  caustic or the light.
- A pi factor in the engine. It would hide the unit that the file holds, and a bake that holds
  irradiance would need a second factor to undo it.
- Asking a baker to store irradiance instead of E/pi. The unit is the file format's documented
  semantic, and a consumer that wants another unit sets the intensity.
- A second direction convention for the older map. The range cut alone differs, so one switch
  covers it.

## Consequences

- `crates/null3d-assets-wasm/src/lightmap.rs` reads a twelve-word header and an explicit scale.
- `packages/cli/src/assets/lightmap-encode.js` takes `--scale` and `--include`, and
  `lightmap-direction.js` takes `--lights-axis`.
- `docs/guides/baked-light-data.md` gives the formula, the caustic-tail choices and the direction
  contract. `skills/null3d-develop/references/api-quickref.md` states them for the skill.
- `tests/image/lightmap-physical.spec.ts` holds the encode, load and render round trip, with
  `tests/pages/lightmap-physical.ts` and its sketch.
