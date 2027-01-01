# D-544: Wetness and waterlines on every standard material

Status: decided and built.

Summary: standard materials take a `wetness` object with a wet amount, a water level and band, a porosity and a soaked roughness, stored in one new material-row vec4. It follows the terrain's albedo and roughness wet law, so a wet wall, rock or hull keeps its texture while it darkens, deepens its hue and turns to a satin film, and the waterline soaks below its height and damps a band above it. The weather add-on drives the same input through `wet.apply(material)`. The row grows by one `vec4f` with no new texture unit, binding, or shader permutation word.

## Question

How can every standard material draw wetness that darkens and glosses porous surfaces the physical way, and a waterline band at a world height, sharing the terrain's albedo and roughness wet law without spending a texture unit, a sampled texture, a binding, or a shader permutation word?

## Rule

- The same albedo and roughness wet law as the terrain drives standard materials: darken the base color by the body color raised to `0.6 * wet * porosity`, lower roughness toward the soaked roughness without ever raising it, and keep the texture and normal map. A material's dark texels darken more than its pale ones, so the hue deepens and the surface does not flatten or turn plastic. The terrain also wets its low height texels first and flattens relief; standard materials have no height channel and keep their normal detail.
- The waterline is in world space: every part at or below `waterLevel` is soaked, the band above it damps and dries over `band` world units with a noise on its upper edge, and the water line itself stays crisp. `amount` and the waterline join by the greater wetness, as the terrain joins its baked map and its band.
- The porosity defaults to the material itself: its roughness times one minus its metalness at each pixel, after its maps. An explicit `porosity` overrides it.
- Every standard material takes the values at creation and at run time, including loaded and custom standard materials. Wetness runs after a custom surface function returns, so the surface that the function returns is wetted even when it replaces `baseColor` or roughness. A material that never asks for wetness reads one wetness vector and returns before any wet work.
- The weather add-on writes its own look into the same values, so rain and its darkening drive walls, rocks and hulls as well as its puddle surface.
- No new texture unit, sampled texture, binding, feature bit, or shader permutation word. The material row grows by one `vec4f`.

## Data

The new `vec4f` takes 16 bytes of each material's row, and one branch on it is all that a dry material
runs in a scene that has a wet one. A scene without one holds no code for it. On WebGL2 the row's texels are followed by the split-sum table, whose first column moves with
the row's size (`DFG_COLUMN`); a unit test in the core and one for the picture pages hold the two
together.

The GPU check against the same engine without wetness read its two scenes as the same at Medium and
High on a Mac: 3.27 against 3.23 ms, 8.03 against 7.88, 4.12 against 3.13 with a noise of 7.5%, and
11.16 against 11.10. Its scenes hold no wet material, so no figure exists for a wet one.

These values come from a Mac on WebGL2, in 8-bit levels. The wall has eleven panels: seven with a
2 x 2 checker, a custom surface pair that replaces its base color after `defaultSurface`, and a
smooth pair with a 2 x 2 normal map.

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

The three GPU paths agreed within 5 levels on every sample.

The picture tests `wetness-sky` and `wetness-sun` draw this wall, and their page checks these
relations. Four faults, planted one at a time, each failed one of the checks: a porosity held at 1,
a waterline in the camera's space, no change of the roughness, and a film that may roughen a surface.

## Look

The wet surface keeps its texture: the checker's contrast changed from 54.6 to 53.5 levels while its mean dropped 36%, so the pattern stays readable and the dark texels deepen more than the pale ones. Porosity controls the darkening: a non-porous surface keeps its albedo while the film still glosses it, and a porous one darkens further than the roughness-derived default. The waterline gives a soaked band below the level and a damp band fading above it, with a noise edge on the upper side and a dry wall beyond the band.

The soaked film joins the same satin roughness of 0.16 that the terrain uses, not the mirror roughness of the weather add-on's puddles. Under the sun at the mirror angle the dry matte surface stays below the wet sheen, and the wet surface does not turn into a flat plastic highlight because its texture and normal map remain and its albedo darkens through the body color rather than a flat multiply. The terrain and the standard material now share one albedo and roughness wet law at their meeting line.

## Decision

- **API:** `StandardValues.wetness` takes `StandardWetness`: `amount` (default 0), `waterLevel` (optional), `band` (default 1.5, above 0), `porosity` (optional, default the surface's own roughness times 1 minus metalness), and `roughness` (default 0.16). A `set` call replaces the whole object with defaults for omitted fields; `{ amount: 0 }` dries the surface and removes its waterline. Development builds validate the ranges with the existing E1217, E1203 and E1108 codes.
- **Row:** the values live in one new `vec4f` at the end of the row: the amount, the water level, the inverse band, and three packed bytes (porosity, soaked roughness, and an automatic-porosity flag). The wet amount, water level and inverse band stay full floats; the two 0-to-1 controls use bytes of 1/255. The surface masks keep the spare float of the occlusion map's transform ([D-540](D-540-surface-masks-by-rule.md)).
- **Shader:** `wet_look` runs on the surface that the fragment stage shades, after `defaultSurface` or a custom `surface` returns, and after the decal's `defaultSurface`. It reads the row through the shared mesh accessor and uses a world position from the camera-relative position plus the camera's world position. The soaked roughness is capped by the dry roughness, so a surface smoother than the film keeps its polish. It runs after the surface masks, so moss and dirt get wet as the rest does, and before a decal's own gloss or tint. It creates no shader variant: its code joins the shaders with the first material that can get wet ([D-566](D-566-shader-parts-on-first-use.md)). The early return is a uniform branch, and a dry material in such a scene does one row read and no noise or math.
- **Weather add-on:** `standardWetness(look, options)` and `wet.standard`/`wet.apply(material, options)` map the rain to `amount`, the look's darkening to `porosity`, and optional world height and band to the waterline, with the standard 0.16 roughness. `set` changes the look; a later `apply` writes it. Since the look's `darken` defaults to 0.5, callers pass `porosity: 0` for bare metal, glass or glazed surfaces whose own porosity is zero.
- **No engine-level scene global:** the material option already covers every standard, custom standard and decal material at creation and at run time, and keeps dry scenes unchanged by default. A scene-wide global would add a frame uniform field and rebuild every shader variant; the weather add-on's apply gives a scene one call per material instead.
- **Left out, with reasons:** standing puddles, rain rings and planar mirror reflections stay in the weather add-on's wet surface block, which needs a depth map, a planar reflection pass and its own texture, none of which fits the standard material's texture budget or its 16 sampled-texture limit. A per-texel wetness map on standard materials would need a new texture unit or a repurposed channel with its own bake; terrain's baked wetness map and the weather add-on's puddle mask already cover that case. Normal-map relief is kept rather than flattened as the terrain flattens its ground relief, because the task keeps the surface's texture and normal detail. The porosity and soaked-roughness bytes quantize those two controls to 1/255, which is below one 8-bit output level.

## Consequences

- `StandardWetness` is public. `wet.standard` and `wet.apply` of the weather add-on write it, and the
  docs of the materials and the terrain describe it.
- Every lit pixel of a standard material reads one more `vec4f` of its row, which on WebGL2 is one
  more texel.
- A custom surface material takes `set({ wetness })` as a standard material does. The names that
  `set` writes itself are the standard values, and `wetness` was missing from that list, so a custom
  material's `set` refused it with E1216 although the shader already wrapped its returned surface
  with `wet_look`. The list now includes it, so the weather add-on's `apply` reaches custom surface
  materials as the API says. A custom material that sets no wetness draws as before.
