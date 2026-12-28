# D-544: Wetness and waterlines on every standard material

Status: decided and built. Task: #931.

Summary: standard materials take a `wetness` object with a wet amount, a water level and band, a porosity and a soaked roughness, stored in one new material-row vec4. It follows the terrain's albedo and roughness wet law, so a wet wall, rock or hull keeps its texture while it darkens, deepens its hue and turns to a satin film, and the waterline soaks below its height and damps a band above it. The weather add-on drives the same input through `wet.apply(material)`. The row grows from 152 to 156 floats (608 to 624 bytes) with no new texture unit, binding, or shader permutation word; the WebGPU core is 529.6 of 535 KB and the start 263.6 of 273 KB, and the browser test passes on WebGPU, compatibility mode and WebGL2.

## Question

How can every standard material draw wetness that darkens and glosses porous surfaces the physical way, and a waterline band at a world height, sharing the terrain's albedo and roughness wet law without spending a texture unit, a sampled texture, a binding, or a shader permutation word?

## Rule

- The same albedo and roughness wet law as the terrain drives standard materials: darken the base color by the body color raised to `0.6 * wet * porosity`, lower roughness toward the soaked roughness without ever raising it, and keep the texture and normal map. A material's dark texels darken more than its pale ones, so the hue deepens and the surface does not flatten or turn plastic. The terrain also wets its low height texels first and flattens relief; standard materials have no height channel and keep their normal detail.
- The waterline is in world space: every part at or below `waterLevel` is soaked, the band above it damps and dries over `band` world units with a noise on its upper edge, and the water line itself stays crisp. `amount` and the waterline join by the greater wetness, as the terrain joins its baked map and its band.
- The porosity defaults to the material itself: its roughness times one minus its metalness at each pixel, after its maps. An explicit `porosity` overrides it.
- Every standard material takes the values at creation and at run time, including loaded and custom standard materials. Wetness runs after a custom surface function returns, so the surface that the function returns is wetted even when it replaces `baseColor` or roughness. A material that never asks for wetness reads one wetness vector and returns before any wet work.
- The weather add-on writes its own look into the same values, so rain and its darkening drive walls, rocks and hulls as well as its puddle surface.
- No new texture unit, sampled texture, binding, feature bit, or shader permutation word. The material row grows by one `vec4f`, which leaves surface masks' spare floats 78 and 79 untouched.

## Data

| Measure | Before | Wetness | Notes |
| --- | --- | --- | --- |
| Material row floats | 152 | 156 | One `vec4f`; 608 to 624 bytes |
| WebGL2 standard map texture units | 15 of 16 | 15 of 16 | No map added |
| WebGPU standard map sampled textures | 16 | 16 | No binding added |
| Shader permutation words | unchanged | unchanged | One branch on a material uniform |
| Core WebGPU wasm, Brotli | 529.4 KB of 535 KB | 529.6 KB of 535 KB | 542,140 to 542,332 bytes on the same base; size gate passes |
| Core WebGL2 wasm, Brotli | 520.9 KB of 528 KB | 521.2 KB of 528 KB | 533,355 to 533,662 bytes on the same base |
| Start, pipelined WebGPU, Brotli | measured at head | 263.6 KB of 273 KB | 96.6% of budget |
| Start, pipelined WebGL2, Brotli | measured at head | 248.5 KB of 273 KB | 91.0% of budget |
| `gltf-worker.js`, Brotli | 18,900 bytes | 18,900 bytes | Same 44 bytes left on every same-base build; inherited warning |

How the data was produced: `bun run build` and `bun run build:check-size` at the branch head, the material row layout tests in `crates/null3d-render` and `crates/null3d-gpu`, and the browser test `tests/image/wetness.spec.ts` on a Mac with Chrome for Testing 156 on WebGPU, WebGPU compatibility mode and WebGL2. The build's size gate passed; its only warning was the inherited `gltf-worker.js` size. The GPU check ran at the review-fix head `ba7f15a639` against the branch parent `e82c571038`'s prepared baseline, in 4 rounds: it passed, with S4 medium 3.23 to 3.27 ms (+1.5%, same, noise 0.7%), S6 medium 7.88 to 8.03 ms (+0.9%, same, noise 0.4%), S4 high 3.13 to 4.12 ms (-1.5%, same, noise 7.5%) and S6 high 11.10 to 11.16 ms (+0.5%, same, noise 1.2%).

The browser test draws eleven wall panels: seven sharing a 2 x 2 sRGB checker, a custom surface pair that replaces its base color after `defaultSurface`, and a smooth pair with a 2 x 2 normal map. It lights them first by ambient light alone and then by a sun at the mirror angle. Its values on WebGL2, in 8-bit levels:

| Check | Result |
| --- | --- |
| Dry checker texels | 85.7 and 31.1; contrast 54.6 |
| Wet by `amount: 1` with the surface's own porosity 0.8 | 64.0 and 10.5; contrast 53.5, mean 37.3 against dry 58.4 |
| `porosity: 0`, wet | 85.4 and 31.3; within 0.3 of dry |
| `porosity: 1`, wet | 59.8 and 7.7; mean 33.8 below the own-porosity wet mean |
| Waterline below the level, dry 69.0 | 44.5, darker and glossier |
| Waterline damp above the level, dry 67.9 | 51.3 |
| Waterline far above the band, dry 63.5 | 64.6, within 1.1 of dry |
| Weather-driven against hand-set equivalent | within 0.4 of a level on every sample |
| Custom surface replacing base color: dry to wet | 136.4 to 129.1, darkens as the standard surface does |
| Smooth surface, roughness 0.05, gloss pair | 158.1 dry and 158.4 wet, within the 10-level tolerance: wetness does not raise roughness |
| Normal map contrast on the smooth pair, gloss | 170.2 dry and 171.1 wet: the normal map stays |
| Sun at mirror angle, `porosity: 0` | dry mean 45.5, wet 255: lower roughness raises the highlight |

The three GPU paths agree within 5 levels on every sample. Unit tests cover the row writer, packing, validation and the weather add-on's mapping and application; all touched unit tests pass (119 of 119 in the three files).

Fault probes, planted one at a time in `lit.wgsl` and rebuilt:

- Porosity forced to 1: the browser test failed at the `porosity: 0` check, 26 levels from the dry panel against the tolerance of 4.
- World position replaced by the camera-relative position in the waterline: the browser test failed at the damp-above-wet ordering, 44.1 against 44.9.
- Roughness mix removed: the browser test failed at the gloss check, dry mean 112.4 against the required 129.1.
- Old roughness mix without the cap: the browser test failed at the smooth pair, 13.45 levels apart against the tolerance of 12 it then had; the final test sets the tolerance to 10.

Each probe was rebuilt in `lit.wgsl` alone, ran the WebGL2 test, and was reverted before the final build. The final build and all four browser tests then passed.

## Look

The wet surface keeps its texture: the checker's contrast changed from 54.6 to 53.5 levels while its mean dropped 36%, so the pattern stays readable and the dark texels deepen more than the pale ones. Porosity controls the darkening: a non-porous surface keeps its albedo while the film still glosses it, and a porous one darkens further than the roughness-derived default. The waterline gives a soaked band below the level and a damp band fading above it, with a noise edge on the upper side and a dry wall beyond the band.

The soaked film joins the same satin roughness of 0.16 that the terrain uses, not the mirror roughness of the weather add-on's puddles. Under the sun at the mirror angle the dry matte surface stays below the wet sheen, and the wet surface does not turn into a flat plastic highlight because its texture and normal map remain and its albedo darkens through the body color rather than a flat multiply. The terrain and the standard material now share one albedo and roughness wet law at their meeting line.

## Decision

- **API:** `StandardValues.wetness` takes `StandardWetness`: `amount` (default 0), `waterLevel` (optional), `band` (default 1.5, above 0), `porosity` (optional, default the surface's own roughness times 1 minus metalness), and `roughness` (default 0.16). A `set` call replaces the whole object with defaults for omitted fields; `{ amount: 0 }` dries the surface and removes its waterline. Development builds validate the ranges with the existing E1217, E1203 and E1108 codes.
- **Row:** the values live in one new `vec4f` at floats 152 to 155: the amount, the water level, the inverse band, and three packed bytes (porosity, soaked roughness, and an automatic-porosity flag). The wet amount, water level and inverse band stay full floats; the two 0-to-1 controls use bytes of 1/255. Surface masks keep their floats 78 and 79, so the two features merge without a row conflict.
- **Shader:** `apply_material_wetness` runs on the surface that the fragment stage shades, after `defaultSurface` or a custom `surface` returns, and after the decal's `defaultSurface`. It reads the row through the shared mesh accessor and uses a world position from the camera-relative position plus the camera's world position. The soaked roughness is capped by the dry roughness, so a surface smoother than the film keeps its polish. It creates no shader variant; the early return is a uniform branch, and a dry material does one row read and no noise or math.
- **Weather add-on:** `standardWetness(look, options)` and `wet.standard`/`wet.apply(material, options)` map the rain to `amount`, the look's darkening to `porosity`, and optional world height and band to the waterline, with the standard 0.16 roughness. `set` changes the look; a later `apply` writes it. Since the look's `darken` defaults to 0.5, callers pass `porosity: 0` for bare metal, glass or glazed surfaces whose own porosity is zero.
- **No engine-level scene global:** the material option already covers every standard, custom standard and decal material at creation and at run time, and keeps dry scenes unchanged by default. A scene-wide global would add a frame uniform field and rebuild every shader variant; the weather add-on's apply gives a scene one call per material instead.
- **Left out, with reasons:** standing puddles, rain rings and planar mirror reflections stay in the weather add-on's wet surface block, which needs a depth map, a planar reflection pass and its own texture, none of which fits the standard material's texture budget or its 16 sampled-texture limit. A per-texel wetness map on standard materials would need a new texture unit or a repurposed channel with its own bake; terrain's baked wetness map and the weather add-on's puddle mask already cover that case. Normal-map relief is kept rather than flattened as the terrain flattens its ground relief, because the task keeps the surface's texture and normal detail. The porosity and soaked-roughness bytes quantize those two controls to 1/255, which is below one 8-bit output level.

## Consequences

- `crates/null3d-render/src/materials.rs` adds `param::WETNESS` and `param::WETNESS_PACKED`, the row layout becomes 39 `vec4f`s (624 bytes), and `crates/null3d-gpu/src/drawlist.rs` records the new row size and wetness texel.
- `crates/null3d-shaders/wgsl/lib/globals.wgsl`, `lib/mesh.wgsl` and `lit.wgsl` add the row field, accessor and wet shift; `lib/mesh.wgsl` gains `MATERIAL_WETNESS_TEXEL` for WebGL2.
- `packages/engine/src/scene/resources.ts` adds `StandardWetness`, validation, packing and the row writer; `packages/engine/src/index.ts` exports the type; generated constants in `packages/engine/src/generated/core.ts` and `gpu.ts` gain the two parameters and the 624-byte row.
- `examples/addons/weather/index.ts` adds `WetStandardOptions`, `standardWetness`, and `WetSurface.standard`/`apply`; its README, `docs/api/materials.md`, `docs/api/terrain.md`, `docs/guides/aaa-look.md`, both skill copies and `skills/null3d-develop/SKILL.md` describe the feature and its weather link.
- `tests/image/wetness.spec.ts`, `tests/pages/wetness.*`, the sketch, the engine material tests and the weather wet tests cover the dry/wet, porosity, waterline, gloss, custom-surface, smooth-surface, normal-map, cross-path and weather-driven cases. No screenshots or docs pictures move, so no image reference is redrawn.
