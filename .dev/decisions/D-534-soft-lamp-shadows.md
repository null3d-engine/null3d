# D-534: Soft edges for spot and point lamp shadows

Status: decided and built. Task: AAA technique, soft lamp shadows.

Summary: A spot or point light's `shadow.angularSize` widens each shadow edge with the gap to its caster, as a directional light's does. The code joins the materials on first use, so a scene without a soft lamp or sun carries none of it. Low keeps the fixed filter at runtime.

## Question

How does a street lamp's shadow stay sharp at a post's foot and soften toward its top, on every GPU path, at no cost to a scene that asks for no soft edges?

## Rule

- The width of an edge is a length in the world: the gap to the caster times `tan(angularSize / 2)`, with the angle across the light's glowing part from 0 to 0.2 radians.
- An edge holds no noise and does not shimmer as the camera moves. Fixed places of the taps keep it still.
- With no `angularSize` on any light, the shipped shaders and the download keep their bytes. The shader word list does not change.
- The three GPU tiers draw the same shadow edges, on a spot light and on a point light.
- Low's `softShadowSamples` of 0 keeps the fixed filter at runtime, as it does for the sun.

## Data

| Measure | Value |
| --- | --- |
| Soft edge radius | `tan(angularSize / 2) * mean gap`, at most 0.5 m, gap searched to 20 m, radius at most half the disc taps in tile texels |
| Blocker search | 12 fixed texel loads over the search disc |
| Disc taps | `softShadowSamples`: 0 on Low, 16 on Medium, 24 on High, 32 on Ultra |
| Reads per shadowed pixel on High | 12 blocker loads + 24 comparison taps = 36, against 9 for the fixed 5 x 5 filter |
| High tile texels | 1024: 1.95 mm per meter from a point light, 2.05 mm per meter from a 1 rad spot light, about 8 mm at 4 m |
| Soft tile view margin | 16 texels instead of 3, about 3.2% coarser texels on a 1024 tile; hard tiles unchanged |
| Angular sizes of the lights | 6 `vec4f` values, 96 B, at the end of the join's shadow settings block; the block grows from 2464 to 2560 B, while a shader without the join reads the 2464 B it had |
| Core wasm, raw | +1,167 to +1,185 B across the four files: threaded WebGPU 542,140 to 542,145 B Brotli (+5 B), threaded WebGL2 533,355 to 533,871 (+516 B), single WebGPU 541,355 to 541,167 (-188 B), single WebGL2 533,210 to 532,983 (-227 B); budgets 535 and 528 KB, no raise |
| Start download | 262.7 KB after Brotli for pipelined WebGPU, of 273.0 KB; the soft-edge code is the lazy `page-sun-joiner.js` file, now 3.4 KB raw and 1.5 KB Brotli |
| Sun join module | 44,341 to 52,533 B WGSL raw and 51,302 to 59,886 B GLSL raw; about 8.8 and 8.6 KB to 10.5 and 9.9 KB Brotli, first use only |

The blocker and disc reads are one per texture sample. A minimum radius of 1.7 tile texels hides the map's own steps, as the sun's edge does. The measured frame cost on the lamp-heavy demos waits for `bench:gpu-check` on a quiet machine, as D-508's did.

## Look

The proof page `tests/pages/lamp-soft.html` draws two unseen plates at different heights over a floor under one spot or point lamp. With `angularSize` 0 the two shadows have the same fixed-width edge. With `angularSize` 0.2 the low plate's edge stays sharp and the high plate's edge widens, on WebGPU, compatibility mode and WebGL2. `tests/image/lamp-soft-shadows.spec.ts` checks those edges and that turning the size off and on during play reaches the same pictures as a fresh start. Island's town at night gives its two nearest street lamps a shadowed spot light with `angularSize` 0.08 beside the point light fill, so the street shows the softened edge on every tier that draws spot shadows.

## Decision

- The soft lamp edge extends the sun's text join: `light_shadow` joins the functions that `REPLACED` names, and the `SUN_JOIN` build holds both the sun's lookup and the lamp lookup. A shader without local lights takes only the sun's part. A point or spot light asks for the join when it casts shadows and has an angular size above 0.
- The lamp lookup uses percentage-closer soft shadows: a fixed 12-tap blocker search over the tile's stored depths finds the mean gap, then a golden-angle disc of `softShadowSamples` comparison taps blends the edge. No ray tracing. The sun's heavier search stays for cascades; a lamp tile gives texel depth directly.
- The lights' angular sizes live in a 96-byte aligned array at the end of the join's `ShadowSettings` block, so a shader without the join keeps its block layout and bytes. The tile key gains a soft flag, and the filter's tap count rides in the unused fourth value of the tile kernel vector. A soft light's tile view reserves 16 texels of margin for its disc; hard tiles keep their exact view and texels.
- The shadow atlas is read as an `unfilterable-float` texture on every path, through `textureGather` on WebGPU and `texelFetch` on WebGL2, and the shaders blend the four comparisons themselves. This removes the depth comparison sampler's limit on reading the atlas's stored depths for the blocker search, and works in compatibility mode, which refuses `textureLoad` on depth texture types.
- Rejected: putting the code in every lit shader, because a scene without soft edges would pay bytes and branches. Rejected: a new permutation word or shader variant, because the text join already pays only where it is used and the word list stays unchanged. Rejected: keeping the atlas depth binding and reading it through a second float texture, because the frame group's fragment texture count already reaches 16 with a custom material's maps.
- The block search uses fixed places rather than random ones, so an edge does not swim under a moving camera. The radius stops at half the taps' reach in the tile so the disc never overruns its taps; a wider edge keeps that widest width.

## Consequences

- `docs/concepts/shadows.md` explains `angularSize` for spot and point lights and the float atlas read; `docs/api/lights.md` lists the option for lamps. Both skills' shadow references name it. The implementation notes record the atlas read change.
- `shadow_tiles.rs` carries each light's angular size and sets the soft margin; the frame's shadow settings block grows by 96 bytes to 2560 for the joined shaders alone. The core's `LightShadow` holds the angular size, and the light option's existing 0 to 0.2 validation now reaches point and spot lights.
- A soft lamp's first use downloads the join's code and rebuilds the materials' pipelines in the background, as a soft sun's does. A stored pipeline list marks a start that used soft edges, so the next visit waits for the join when it loads.
- The proof sketch and spec jump the edge width at two caster gaps, check the live switch, and run on all three GPU tiers. A scene that sets no angular size keeps the hard shader and its bytes.
- The join check covers every built shader that reads the sun's lookup, which now also replaces `light_shadow`; a shader without `light_shadow` is accepted with only the sun's functions.
