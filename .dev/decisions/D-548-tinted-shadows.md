# D-548: Tinted shadows from colored glass and thin cloth

Status: decided and built.

Summary: a standard or custom material's new `shadowTransmission` linear color tints the shadow it casts, through sun cascades and lamp tiles on WebGPU, compatibility mode and WebGL2. One extra `vec4f` in the material row and an optional second shadow pass draw the transmitted color into a map at the opaque copy's texture binding, since the mapped standard shader already uses the device's sixteen sampled textures. Screen-space reflections take a frame off while tinted shadows draw, as they read that binding.

## Question

Light through stained glass, a colored filter or thin cloth keeps its color, so the shadow it casts takes that color. What is the smallest path that carries a transmitted color from a shadow caster to the receivers of sun cascades and point and spot light tiles, on every GPU path, inside the device's sampled texture and start budget, with no tint pass or tint map for scenes whose live materials have no tint color?

## Rule

- A material without `shadowTransmission` casts the gray shadow that it casts today, and a scene whose live materials have no tint color draws no tint pass and holds no tint map; its shaders hold no code of the tint, so it pays nothing.
- A color tints each channel of the direct light that the shadow hides: `lit + (1 - lit) * tint`, with `lit` the shadow's visibility. Black leaves the shadow unchanged.
- The material's `thickness`, `attenuationColor` and `attenuationDistance` absorb part of the transmitted color by Beer's law, as for transmission.
- Sun cascades and the shadow atlas's tiles carry the tint on WebGPU, compatibility mode and WebGL2, including the Low preset's cascades and its spot-light tiles.
- A decal takes no `shadowTransmission` color and never turns the tint pass on, since a decal casts no shadow.
- Every added sampled texture binding is forbidden: WebGPU guarantees 16 sampled textures a fragment stage, and a mapped standard material uses all 16 (eight in the frame group and eight maps).

## Data

GPU time of a page of 40 casters under one sun, with every caster's material switched between no tint and red in turns, on a Mac with an Apple GPU:

| Preset and path | No tint | Tint | Added |
| --- | --- | --- | --- |
| High, WebGPU | 5.06 ms | 5.85 ms | 0.79 ms |
| Medium, WebGPU | 2.22 ms | 2.80 ms | 0.59 ms |
| Low, WebGPU | 2.18 ms | 2.73 ms | 0.55 ms |
| Low, WebGL2 | 2.80 ms | 3.82 ms | 1.03 ms |

The CPU's own work changed by under 0.02 ms on the WebGPU runs. WebGL2 at Medium and High is not judged: the GPU's clock changed between the two sides. Other devices are not measured.

A first form kept the tint's branch in every lit shader. GPU time of the benchmark scenes without a tint in that form, against the same engine without this feature, on the same Mac:

| Scene and preset | Before | After | Change | Noise |
| --- | --- | --- | --- | --- |
| s4, Medium | 3.26 ms | 3.39 ms | +3.6% | 0.3% |
| s6, Medium | 8.09 ms | 8.50 ms | +5.1% | 1.8% |
| s4, High | 5.34 ms | 5.67 ms | +6.9% | 1.9% |
| s6, High | 11.28 ms | 11.23 ms | +0.4% | 1.6% |

The GPU check called each of these the same. Three of the four changes are above their noise, so the fixed branch had a cost, and the branch went. The sampling code now joins the shaders on first use, and no run measures the scenes since.

The clouds and the far hills shade the tinted light since the first table's runs, which adds two reads of a value that the shadow already has. No run measures that change.

How the data was produced: the first table comes from the page `tests/pages/colored-shadow-cost.ts`, run with `NULL3D_COLORED_SHADOW_COST=1`. The second comes from four rounds of `bun run bench:gpu-check --measure`.

## Look

The options draw the same look: the light that a caster lets through, in the material's color. The color attachment and the texture of its own differ from the choice only in the tint's sharpness and in the passes that could read it.

## Decision

Each standard or custom material takes a `shadowTransmission` color, stored as three linear floats at the start of a `vec4f` of its own in the material row (`param::SHADOW_TRANSMISSION`), with zero as the default. The tint pass draws casters with the same vertex and depth state as the depth pass, through three new `shadow_depth.wgsl` templates (`shadow_tint`, `shadow_tint_cutout`, `shadow_tint_cutout_map`) and a `TINT` bit for custom and instanced casters. Each cascade and tile writes its transmitted color (`through * exp(-(-log(attenuationColor) / attenuationDistance) * thickness)`) to its layer of one `RGBA8_UNORM` array with a transient depth target. The graph keeps the array only while a material has a tint color and a shadow light draws, and the builders make the layout again when that changes.

A decal material omits `shadowTransmission` from its values: a development build refuses it in the constructor, `set` and `setUniform`, and a production build ignores it, so a decal cannot turn the tint pass on.

The caster layout keeps each unmasked caster's material id while tints are on: its instance record names the material whose transmitted color the tint shader reads, where the depth pass alone uses one material id for every unmasked caster. A changed tint is consumed before the frame plans its shadows, so a held cascade or tile draws the new color in the same frame rather than one frame late. The values that change it are the transmission color, and for a tinted material the thickness, the attenuation color and the attenuation distance. A new shape of the map comes up empty, so every tile draws in that frame, past the cap on a frame's redraws. A new color alone keeps the cap: a tile that waits shows its old color for a frame. A caster draws nothing while its pipeline builds, so every cascade draws once more when the tints' pipelines are built. Changing the tint writes three floats into the row without allocating: the old and new colors are compared in place before the copy.

The sampling code joins the shaders with the first material that has a tint color ([D-566](D-566-shader-parts-on-first-use.md)). A branch in every lit shader was rejected: scenes without a tint paid for it.

The receiver side reuses frame binding 15, the copy of the opaque color that screen-space reflections and transmission read. The WGSL declaration moved to `null3d::opaque_copy`, so refraction, screen-space reflections and shadows share one declaration instead of colliding. The camera's opaque pass binds the tint map there when tints are on, and the fourth filter value of the `ShadowTiles` uniform, which holds a soft lamp's taps, carries the flag of an active tint as a half step past that whole number: with the flag off, or for blended and weighted materials, shadow sampling stays scalar. A one-by-one blank array leaves the binding valid when no copy exists.

The tint fills the light that the objects hide, and then the clouds and the far hills shade the sum. So a tinted shadow under a cloud is as dark as the floor beside it. The shader join of the soft clouds gives the tint the same clouds.

Rejected options:

- A color attachment on the depth shadow pass: the cascades' map sizes and the atlas's tile sizes differ, and a pass can attach one size only.
- A new sampled texture binding: a mapped standard material uses all 16 sampled textures a WebGPU fragment stage guarantees. A 2D array in the place of another texture, or the lighting table in another place, would change every lit shader. Reusing binding 15 changes only the shadow sampling code.
- Deriving the tint from `diffuseTransmission` alone: it describes light through the surface to its back, not the shadow a panel casts, and leaves no color for a glass pane.

## What is left out, and why

- **Transmission and parallax relief receivers, blended and weighted surfaces, decals, lines, the moment layer, the light that the subsurface blur spreads, and custom surfaces that write `s.sunlight` keep gray shadows.** Their frame groups or texture budgets do not bind the tint map at the shared unit: transmission and parallax need the opaque copy or lack the unit, and the other passes hold the copy or draw in another group. Of them, every material that casts a shadow still casts a tinted one when it sets `shadowTransmission`; decals cast no shadow and take no such option.
- **Fog and the volumetric light shafts keep gray shadows.** The fog pass reads the sun's shadow from the depth map itself and lamps from the scalar shadow factor, without the tint map. It is a separate composite pass with its own sampling.
- **The shadow catcher keeps gray shadows.** A shadow catcher material takes no `shadowTransmission` option and reads the scalar sun shadow in its shader.
- **A tint on a material whose objects all have `castShadows: false`, or on an unused live material, still turns the tint pass on and screen-space reflections off while a shadow light draws.** The engine's trigger counts live materials with a tint above zero, not the objects that cast, so it need not scan casters every frame.
- **Screen-space reflections stay off in any frame where a live material has a tint color above zero and the sun or a lamp casts shadows, even if no object casts through that material.** Both read the opaque copy at binding 15, and the device's sampled texture count leaves no second unit for the tint map. The graph turns reflections off for those frames, so they cost nothing.
- **Overlapping tinted casters do not compound.** The nearest caster's transmitted color wins at each tint texel, as its depth wins the shadow map. Thin layers in a stack show only the first one's color.
- **An opaque object behind a tinted caster has no shadow of its own on the surface behind both.** The map holds the color of the caster nearest to the light, so the surface takes the glass's full color where the object should hide the light. A right result needs a second depth, of the nearest opaque caster, in each layer: one more pass, and one more texture that a mapped standard material has no unit for.
- **Thickness is the material's `thickness` value in the mesh's own units, not multiplied by the object's scale.** The caster shader reads no model matrix scale for shadows; a scaled pane keeps its material's density.
- **The tint map holds one color per caster, with no maps and no refraction.** There is no shadow-transmission map, dispersion or angle dependence.
- **The tint runs at up to 1,024 texels a side whatever the cascade or tile size.** A 4,096-texel Ultra cascade's shadow keeps its edge resolution while its tint blends over a coarser grid. Soft sun edges (the angular-size filter) keep the scalar softness with a sharp tint underneath.
- **No glTF extension maps to it.** `KHR_materials_diffuse_transmission` has no shadow color in the format; the option is a null3D material value.

## Consequences

- A material row holds one more `vec4f`, on every GPU path.
- While a tint is live, the shadow maps draw their casters twice, and the tint map takes a layer of up to 1,024 texels a side for each cascade and tile: 112 MiB at the most layers that Ultra allows.
- Screen-space reflections stop in the frames that draw a tint.
- The tint's caster shaders load on first use, so a page without a tint downloads none of them. A custom material that casts shadows compiles more builds, for its tinted casters: one for each of its opaque caster builds.
- A feature that needs the opaque copy in the camera's opaque pass has to share its binding with the tint map.
