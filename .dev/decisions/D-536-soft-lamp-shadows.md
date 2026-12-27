# D-536: Soft edges for spot and point lamp shadows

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
| Blocker search | 17 fixed texel loads: one at the receiver's own texel, four on a ring at 1.7 texels, and 12 spread evenly over the search disc |
| Disc taps | `softShadowSamples`: 0 on Low, 16 on Medium, 24 on High, 32 on Ultra |
| Reads per shadowed pixel, WebGPU | 17 blocker loads + one `textureGather` per disc tap: 33 on Medium, 41 on High, 49 on Ultra, against 9 gathers for the fixed 5 x 5 filter (4 for the 3 x 3 filter) |
| Reads per shadowed pixel, WebGL2 | 17 blocker loads + four texel reads per disc tap: 81 on Medium, 113 on High, 145 on Ultra, against 36 loads for the fixed 5 x 5 filter (16 for 3 x 3, which the comparison sampler used to serve in 9 and 4 samples) |
| High tile texels | 1024: 1.95 mm per meter from a point light, 2.05 mm per meter from a 1 rad spot light, about 8 mm at 4 m |
| Soft tile view margin | 16 texels instead of 3, about 3.2% coarser texels on a 1024 tile, while `softShadowSamples` is above 0; hard tiles and Low (whose taps are 0) keep the 3-texel margin and the hard view |
| Angular sizes of the lights | 6 `vec4f` values, 96 B, at the end of the join's shadow settings block; the block grows from 2464 to 2560 B, while a shader without the join reads the 2464 B it had |
| Core wasm, Brotli | threaded WebGPU 542,266 B, threaded WebGL2 533,510 B, single WebGPU 541,663 B, single WebGL2 533,560 B: +121, -361, +496 and +577 B over the first branch head (raw +11 to +15 B); budgets 535 and 528 KB, no raise |
| Start download | 262.7 KB after Brotli for pipelined WebGPU, of 273.0 KB; the soft-edge code is the lazy `page-sun-joiner.js` file, now 3.4 KB raw and 1.5 KB Brotli |
| Sun join module | 52,533 to 58,657 B WGSL raw (10.5 to 11.5 KB Brotli) and 59,886 to 66,688 B GLSL raw (9.9 to 10.9 KB Brotli); first use only |

The WebGPU blocker and disc reads are one texture read each: a blocker `textureLoad` returns one texel and a disc `textureGather` returns four. On WebGL2, `texelFetch` returns one texel, so the blocker search is 17 loads and each disc tap compares four texels in four loads. The fixed filter pays the same four loads per four-texel block there, where the comparison sampler it replaced read them in one filtered sample, so every hard lamp shadow on WebGL2 costs four times the sample reads it did before this change. A minimum radius of 1.7 tile texels hides the map's own steps, as the sun's edge does. The measured frame cost on the lamp-heavy demos waits for `bench:gpu-check` on a quiet machine, as D-508's did.

## Look

The proof page `tests/pages/lamp-soft.html` draws two unseen plates at different heights over a floor under one spot or point lamp. With `angularSize` 0 the two shadows have the same fixed-width edge. With `angularSize` 0.2 the low plate's edge stays sharp and the high plate's edge widens, on WebGPU, compatibility mode and WebGL2. `tests/image/lamp-soft-shadows.spec.ts` checks those edges and that turning the size off and on during play reaches the same pictures as a fresh start.

The proof page `tests/pages/lamp-soft-receiver.html` proves the receiver plane and the near taps. Its wall case hangs a vertical two-sided slab as the soft lamp's only caster: the frame with the wall casting and the frame with its shadows off differ by less than 0.003 mean luma over the wall and by more than 0.02 luma in under 0.5% of its pixels, on WebGPU, compatibility mode and WebGL2; the same page with the plane disabled in the shader shows small self-shadowing on the wall (0.04 mean luma, up to 20 levels off). Its post case puts a 4.2 cm square post, about four texels of the 1,024-texel tile across, 0.6 m above a ground sheet: with `angularSize` 0.08 the soft frame's centre is less than 0.6 of the lit ground's luma, and with the post not casting it returns to within 5%; with the pre-fix shader the post case failed on all three tiers because the wide search missed the post and returned full light. `tests/image/lamp-soft-receiver.spec.ts` checks both on the three tiers and checks that WebGL2's `?depth=standard` mode draws no lamp shadows and keeps the wall lit.

Island's town at night gives its two nearest street lamps a shadowed spot light with `angularSize` 0.08 beside the point light fill, so the street shows the softened edge on every tier that draws spot shadows. A close view 6.3 m above the ground and 3.5 m to the side of one of those lamps shows its post, its ground pool and the lantern's shadow pattern on the ground on WebGPU, compatibility mode and WebGL2. With `angularSize` 0 against 0.08, the static ground (the left 420 columns, clear of the swaying tree) differs by a mean of 0.38 levels and up to 78 levels on WebGPU, and 0.34 and 66 levels on WebGL2, with 894 and 1,429 pixels over 4 levels along the shadow pattern's edges. The spot takes 25.9% of its lamp's light (0.35 / 1.35, the ratio the town code sets) and the point fill keeps 74.1% (1 / 1.35), so the pair gives the lamp's original light: the spot's cone is 1.5 rad with 0.05 penumbra, which holds the whole ground pool. Against a frame from the branch without the shadowed spots, 71.8% of the static ground's pixels stay within 3% of their luma (median 1.000, 5th to 95th percentile 0.879 to 1.009); the lower tail is the soft shadows themselves, which darken by the spot's 25.9% share, and the lit ground shows no added brightness.

## Decision

- The soft lamp edge extends the sun's text join: `light_shadow` joins the functions that `REPLACED` names, and the `SUN_JOIN` build holds both the sun's lookup and the lamp lookup. A shader without local lights takes only the sun's part. A point or spot light asks for the join when it casts shadows and has an angular size above 0.
- The lamp lookup uses percentage-closer soft shadows: a blocker search over the tile's stored depths finds the mean gap, then a golden-angle disc of `softShadowSamples` comparison taps blends the edge. No ray tracing. The sun's heavier search stays for cascades; a lamp tile gives texel depth directly.
- Every blocker texel and every disc texel compares with the receiver's own plane, as the sun's filter does: `lamp_soft_plane` builds it through the receiver's point before the biases move it, from the surface's unit normal and each row of the tile's perspective matrix, less a margin toward the light of 0.01 m plus up to one caster-offset texel (at most 0.05 m). The blocker search uses the nearest-to-light of the plane's distance and the receiver's biased distance at each texel; the disc compares each of the four texels around a tap with the closer-to-light of the plane's depth there and the receiver's biased depth. Where the surface is nearly edge-on to the tile's view the plane's slope stops at a tangent of 10. Without the plane a two-sided or sloped caster, such as a wall under a street lamp or the ground in a point light's side tile, finds its own stored texels as blockers and darkens its lit surface.
- The blocker search has one texel at the receiver's own place, four on a ring at the fixed filter's 1.7-texel reach, and then 12 taps spread evenly over the search disc's area. An area-uniform 12-tap disc alone leaves its centre 0.204 of its reach empty: at High and an angular size of 0.2 that is a 2.45-texel hole, so a post about four texels across could miss every tap and the search's empty result returned full light before the disc ran. The centre texel and the ring cover the hole, and keep a thin caster's shaded centre and soft edge.
- The lights' angular sizes live in a 96-byte aligned array at the end of the join's `ShadowSettings` block, so a shader without the join keeps its block layout and bytes. The tile key gains a soft flag, and the filter's tap count rides in the unused fourth value of the tile kernel vector. A soft light's tile view reserves 16 texels of margin for its disc; hard tiles keep their exact view and texels.
- The shadow atlas is read as an `unfilterable-float` texture on every path, through `textureGather` on WebGPU and `texelFetch` on WebGL2, and the shaders blend the four comparisons themselves. This removes the depth comparison sampler's limit on reading the atlas's stored depths for the blocker search, and works in compatibility mode, which refuses `textureLoad` on depth texture types.
- Rejected: putting the code in every lit shader, because a scene without soft edges would pay bytes and branches. Rejected: a new permutation word or shader variant, because the text join already pays only where it is used and the word list stays unchanged. Rejected: keeping the atlas depth binding and reading it through a second float texture, because the frame group's fragment texture count already reaches 16 with a custom material's maps.
- The blocker search uses fixed places rather than random ones, so an edge does not swim under a moving camera. The radius stops at half the taps' reach in the tile so the disc never overruns its taps; a wider edge keeps that widest width.
- The join also fits a shader that reads a lamp's shadow and not the sun's: it takes the lamp's functions and the functions that its own `light_shadow` reads, in the order the join's file declares them, and leaves the shader's sun lookup and its comparison-sampler binding alone. Volumetric fog light shafts and the debug view's local-shadow view take the same soft edge on their `light_shadow` calls. A shader with the sun's lookup still takes the sun's part too.

## Consequences

- `docs/concepts/shadows.md` explains `angularSize` for spot and point lights and the float atlas read; `docs/api/lights.md` lists the option for lamps. Both skills' shadow references name it. The implementation notes record the atlas read change.
- `shadow_tiles.rs` carries each light's angular size and sets the soft margin while `softShadowSamples` is above 0, so Low's tiles keep the hard view, texels and redraw key; the frame's shadow settings block grows by 96 bytes to 2560 for the joined shaders alone. The core's `LightShadow` holds the angular size, and the light option's existing 0 to 0.2 validation now reaches point and spot lights.
- In WebGL2's `standard` depth mode the engine draws no shadows, as `docs/concepts/backends.md` says: the quality gate turns the sun's shadows off and the runner gives the spot and point lights no tiles there. The float atlas compare would otherwise read `1 - depth` against the reversed reference and darken every lamp shadow.
- A soft lamp's first use downloads the join's code and rebuilds the materials' pipelines in the background, as a soft sun's does. A stored pipeline list marks a start that used soft edges, so the next visit waits for the join when it loads.
- The proof sketch and spec jump the edge width at two caster gaps, check the live switch, and run on all three GPU tiers. A scene that sets no angular size keeps the hard shader and its bytes.
- Island's shadowed spots take 25.9% of their lamp's light within a wide cone and their point fills keep the other 74.1%, so the lamps' night look stays as it was outside the shadows (the close capture's check is in Look).
- The join check covers every built shader that reads the sun's lookup or a lamp's, which now also replaces `light_shadow`; a shader without `light_shadow` is accepted with only the sun's functions, and a shader without the sun's lookup with only the lamp's.
- `tests/pages/lamp-soft-receiver.html` and `tests/image/lamp-soft-receiver.spec.ts` prove the receiver plane and the near taps: a vertical two-sided wall that is a soft lamp's only caster gives the same frame whether it casts or not, and a 4.2 cm post about four tile texels across darkens the ground under it with a soft edge, on every GPU tier.
